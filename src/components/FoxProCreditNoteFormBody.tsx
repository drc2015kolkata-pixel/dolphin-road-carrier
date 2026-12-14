import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Plus,
  RotateCcw,
  ScanLine,
  Trash2,
} from 'lucide-react';
import {
  BillCopyCount,
  CompanySettings,
  Invoice,
  InvoiceConsignmentRow,
} from '../types/erp';
import { ALL_INDIA_STATES_DISTRICTS } from '../lib/dropdownMasterStore';
import {
  amountToIndianWords,
  formatDateDDMMYYYY,
  formatINR,
  todayISO,
} from '../lib/formatters';
import { UnlimitedSearchMultiSelect } from './UnlimitedSearchMultiSelect';

export interface FoxProCreditNoteFormBodyProps {
  readOnly: boolean;
  company: CompanySettings;
  ownerUid: string;

  docKind: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
  onChangeDocKind: (nextKind: 'Tax Invoice' | 'Credit Note' | 'Debit Note') => void;
  editingInvoiceId: string | null;
  onResetInvoiceForm: () => void;

  // Header Strip Fields
  invoiceNo: string;
  onChangeInvoiceNo: (val: string) => void;
  invoiceNoOptions: string[];

  invoiceDate: string;
  onChangeInvoiceDate: (val: string) => void;

  againstInvoiceId: string;
  againstInvoiceNo: string;
  onSelectOriginalBillNo: (val: string) => void;
  allTaxInvoices: Invoice[];

  billId: string;
  onChangeBillId: (val: string) => void;
  onRecallByBillId: () => void;

  againstBillDate: string;
  onChangeAgainstBillDate: (val: string) => void;

  againstBillAmount: string;
  onChangeAgainstBillAmount: (val: string) => void;

  partyName: string;
  onPartySelect: (name: string) => void;
  partyOptions: string[];

  // Body Left Description (8 ruled lines)
  creditDebitReason: string;
  setCreditDebitReason: (val: string) => void;
  descriptionOptions: string[];

  // Body Right Values & Taxes
  ngstValue: string;
  setNgstValue: (val: string) => void;
  taxableSubtotal: number;
  onChangeTaxableValue: (nextTaxable: number) => void;

  gstRate: number;
  setGstRate: (val: number) => void;
  effectiveGstRate: number;
  interstate: boolean;
  setInterstate: (val: boolean) => void;
  reverseCharge: boolean;
  setReverseCharge: (val: boolean) => void;
  isExportCountry: boolean;
  cgstAmt: number;
  sgstAmt: number;
  igstAmt: number;

  grossBillAmount: number;
  manualTotalOverride: string | null;
  setManualTotalOverride: (v: string | null) => void;

  // Bottom Status & Save/Print Strip
  billStatusText: string;
  onChangeBillStatusText: (val: string) => void;
  gstExemptionNoteYn: 'Y' | 'N' | '';
  setGstExemptionNoteYn: (val: 'Y' | 'N' | '') => void;
  saveBillYn: 'Y' | 'N';
  setSaveBillYn: (val: 'Y' | 'N') => void;
  printBillPdfYn: 'Y' | 'N';
  setPrintBillPdfYn: (val: 'Y' | 'N') => void;

  // Multi-select companion values
  multiFieldValues: Record<string, string[]>;
  onChangeMultiFieldValues: (fieldKey: string, vals: string[]) => void;

  // Collapsible Advanced ERP Panel Props
  onOpenBiltyModal: () => void;
  unbilledCnCount: number;
  onOpenScanStudio: () => void;
  rows: InvoiceConsignmentRow[];
  setRows: React.Dispatch<React.SetStateAction<InvoiceConsignmentRow[]>>;
  finalizeBill: boolean;
  onChangeFinalizeBill: (v: boolean) => void;
  billedAtBranch: string;
  onChangeBilledAtBranch: (v: string) => void;
  branchOptions: string[];
  partyAddress: string;
  setPartyAddress: (v: string) => void;
  partyGstin: string;
  onChangePartyGstin: (v: string) => void;
  gstinOptions: string[];
  partyStateCode: string;
  onChangePartyStateCode: (v: string) => void;
  partyPan: string;
  onChangePartyPan: (v: string) => void;
  billingCountry: 'India' | 'Nepal' | 'Bangladesh' | 'Bhutan';
  onChangeBillingCountry: (v: 'India' | 'Nepal' | 'Bangladesh' | 'Bhutan') => void;
  gstPaidBy: 'Consignee' | 'Consignor' | 'Transporter' | 'Others';
  onChangeGstPaidBy: (v: 'Consignee' | 'Consignor' | 'Transporter' | 'Others') => void;
  remarks: string;
  setRemarks: (v: string) => void;
  remarkOptions: string[];
  billFootnote: string;
  setBillFootnote: (v: string) => void;
  footnoteOptions: string[];
  additionalNotes: string;
  setAdditionalNotes: (v: string) => void;
  autoRoundOff: boolean;
  setAutoRoundOff: (v: boolean) => void;
  roundOffAmt: number;
  copyCount: BillCopyCount;
  setCopyCount: (v: BillCopyCount) => void;
  includeAnnexure: boolean;
  setIncludeAnnexure: (v: boolean) => void;
  effectiveNarration: string;
  narrationCustom: boolean;
  onResetNarration: () => void;
  onChangeNarration: (v: string) => void;

  invValidationError: string | null;
  scanMsg: string | null;
}

const cnLabelCls =
  'bg-[#4E6466] text-white text-[11px] font-bold px-1.5 py-0.5 leading-tight whitespace-nowrap flex items-center justify-end shrink-0';

const cnInputCls =
  'w-full h-[22px] bg-white border border-slate-500 px-1.5 text-[11px] font-bold text-black focus:outline-none focus:ring-1 focus:ring-blue-700';

const cnMultiInputCls =
  '!h-[22px] !min-h-[22px] !py-0 !px-1.5 !rounded-none !border !border-slate-500 !bg-white !text-[11px] !font-bold !text-black';

export const FoxProCreditNoteFormBody: React.FC<FoxProCreditNoteFormBodyProps> = (p) => {
  const [showExtraErpPanel, setShowExtraErpPanel] = useState(false);

  // Split Description / CreditDebitReason across the 8 white horizontal ruled lines
  const rawLines = (p.creditDebitReason || '').split('\n');
  const descLines = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => rawLines[i] ?? '');
  const updateDescLine = (idx: number, val: string) => {
    const next = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === idx ? val : descLines[i] || ''));
    while (next.length > 0 && !next[next.length - 1].trim()) {
      next.pop();
    }
    const joined = next.join('\n');
    p.setCreditDebitReason(joined);
    if (idx === 0) {
      p.setRows((prev) =>
        prev.map((r, i) => (i === 0 ? { ...r, description: val || r.description } : r))
      );
    }
  };

  const noteTypeChar =
    p.docKind === 'Debit Note' ? 'D' : p.docKind === 'Tax Invoice' ? 'T' : 'C';

  const gstPctOptions = ['0.00', '2.50', '5.00', '6.00', '9.00', '12.00', '18.00', '28.00'];
  const sgstPctVal =
    p.isExportCountry || p.interstate ? '0.00' : (p.effectiveGstRate / 2).toFixed(2);
  const cgstPctVal =
    p.isExportCountry || p.interstate ? '0.00' : (p.effectiveGstRate / 2).toFixed(2);
  const igstPctVal =
    !p.isExportCountry && p.interstate ? p.effectiveGstRate.toFixed(2) : '0.00';

  const ngstNum = Math.max(0, Number(p.ngstValue) || 0);
  const combinedTotalAmt = Number((p.grossBillAmount + ngstNum).toFixed(2));

  const billNoSelectOptions = p.allTaxInvoices.map(
    (x) => `${x.invoiceNo} · ${x.partyName} (₹${formatINR(x.grandTotal)})`
  );

  const handleTaxPctChange = (kind: 'sgst' | 'cgst' | 'igst', raw: string) => {
    const num = Math.max(0, Number(raw) || 0);
    if (kind === 'igst') {
      p.setInterstate(true);
      p.setGstRate(num);
    } else {
      p.setInterstate(false);
      p.setGstRate(Number((num * 2).toFixed(2)));
    }
  };

  return (
    <div className="border-[3px] border-[#3870B8] bg-[#648CC8] select-none shadow-md">
      {/* ===================================================================== */}
      {/* TOP BLUE WINDOW BAR (MATCHES FOXPRO CN/DN ENTRY FORM)                 */}
      {/* ===================================================================== */}
      <div className="bg-[#648CC8] px-2 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={p.onOpenBiltyModal}
          className="bg-[#7C2B2B] hover:bg-[#662222] text-white text-[11px] font-bold px-2 py-0.5 cursor-pointer"
          title="Press F2 or click to select Unbilled / Billed CNs & Bill details"
        >
          &lt;Press F2 to Select and other details ({p.unbilledCnCount})
        </button>

        <div className="bg-[#565A5C] px-4 py-0.5 text-white font-bold italic text-sm tracking-wide uppercase">
          {p.docKind === 'Debit Note'
            ? 'DEBIT NOTE ENTRY SYSTEM'
            : 'CREDIT NOTE ENTRY SYSTEM'}
        </div>

        <button
          type="button"
          onClick={() => setShowExtraErpPanel((v) => !v)}
          className="bg-[#4E6466] hover:bg-[#3F5254] text-white text-[11px] font-bold px-2 py-0.5 inline-flex items-center gap-1 cursor-pointer"
        >
          {showExtraErpPanel ? (
            <>
              <ChevronUp className="w-3 h-3" />
              Hide Extra Settings
            </>
          ) : (
            <>
              <ChevronDown className="w-3 h-3" />
              Extra ERP Settings
            </>
          )}
        </button>
      </div>

      {/* Inline Validation / Status Strip */}
      {p.invValidationError && (
        <div className="mx-2 mb-1 px-3 py-1 bg-red-100 border border-red-400 text-xs font-bold text-red-900">
          {p.invValidationError}
        </div>
      )}
      {p.scanMsg && (
        <div className="mx-2 mb-1 px-3 py-1 bg-emerald-100 border border-emerald-400 text-[11px] font-bold text-emerald-950">
          {p.scanMsg}
        </div>
      )}

      {/* ===================================================================== */}
      {/* UPPER BRICK-RED HEADER BAND                                           */}
      {/* ===================================================================== */}
      <div className="mx-2 mb-1.5 bg-[#8E3538] border border-slate-700 rounded-md px-3 py-2 space-y-1.5 text-xs">
        {/* ROW 1: NOTE NO | (C)redit Note No | DATE | Bill NO */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
          <div className="md:col-span-3 grid grid-cols-[78px_1fr] items-center gap-1">
            <div className={cnLabelCls}>NOTE NO :</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Credit Note Number"
              value={p.invoiceNo}
              onChange={(v) => p.onChangeInvoiceNo(v.toUpperCase())}
              selectedValues={p.multiFieldValues.cn_noteNo || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_noteNo', vals)}
              options={p.invoiceNoOptions}
              storageKey="drc_cn_noteno_opts"
              required
              uppercase
              placeholder={p.docKind === 'Debit Note' ? '/DR/0001/' : '/CR/0001/'}
              inputClassName={`${cnMultiInputCls} font-mono-num`}
            />
          </div>

          <div className="md:col-span-3 grid grid-cols-[120px_52px] items-center gap-1">
            <div className={cnLabelCls}>
              {p.docKind === 'Debit Note' ? '(D)ebit Note No:' : '(C)redit Note No:'}
            </div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Credit or Debit Note Flag"
              value={noteTypeChar}
              onChange={(val) => {
                const c = val.trim().toUpperCase().slice(0, 1);
                if (c === 'D') p.onChangeDocKind('Debit Note');
                else if (c === 'T') p.onChangeDocKind('Tax Invoice');
                else p.onChangeDocKind('Credit Note');
              }}
              selectedValues={p.multiFieldValues.cn_kindChar || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_kindChar', vals)}
              options={['C', 'D', 'T']}
              storageKey="drc_cn_kind_opts"
              uppercase
              inputClassName={`${cnMultiInputCls} text-center`}
            />
          </div>

          <div className="md:col-span-3 grid grid-cols-[56px_1fr] items-center gap-1">
            <div className={cnLabelCls}>DATE :</div>
            <input
              type="date"
              required
              value={p.invoiceDate}
              onChange={(e) => p.onChangeInvoiceDate(e.target.value)}
              className={`${cnInputCls} font-mono-num`}
            />
          </div>

          <div className="md:col-span-3 grid grid-cols-[64px_1fr] items-center gap-1">
            <div className={cnLabelCls}>Bill NO :</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Against Original Bill No"
              value={p.againstInvoiceNo}
              onChange={p.onSelectOriginalBillNo}
              selectedValues={p.multiFieldValues.cn_billNo || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_billNo', vals)}
              options={billNoSelectOptions}
              storageKey="drc_cn_billno_opts"
              uppercase
              placeholder="Select Original Bill..."
              inputClassName={`${cnMultiInputCls} font-mono-num`}
            />
          </div>
        </div>

        {/* ROW 2: Bill ID | Bill Date | Bill Amount | Name */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
          <div className="md:col-span-3 grid grid-cols-[78px_1fr] items-center gap-1">
            <div className={cnLabelCls}>Bill ID :</div>
            <input
              type="text"
              value={p.billId}
              onChange={(e) => p.onChangeBillId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  p.onRecallByBillId();
                }
              }}
              placeholder="003"
              className={`${cnInputCls} font-mono-num`}
            />
          </div>

          <div className="md:col-span-2 grid grid-cols-[68px_1fr] items-center gap-1">
            <div className={cnLabelCls}>Bill Date :</div>
            <input
              type="date"
              value={p.againstBillDate}
              onChange={(e) => p.onChangeAgainstBillDate(e.target.value)}
              className={`${cnInputCls} font-mono-num`}
            />
          </div>

          <div className="md:col-span-3 grid grid-cols-[86px_1fr] items-center gap-1">
            <div className={cnLabelCls}>Bill Amount :</div>
            <input
              type="number"
              step="0.01"
              min={0}
              aria-label="Original Bill Amount"
              value={p.againstBillAmount}
              onChange={(e) => p.onChangeAgainstBillAmount(e.target.value)}
              className={`${cnInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="md:col-span-4 grid grid-cols-[54px_1fr] items-center gap-1">
            <div className={cnLabelCls}>Name :</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Party Name"
              value={p.partyName}
              onChange={p.onPartySelect}
              selectedValues={p.multiFieldValues.cn_party || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_party', vals)}
              options={p.partyOptions}
              storageKey="drc_cn_party_opts"
              required
              uppercase
              placeholder="Select / Search Party Name..."
              inputClassName={cnMultiInputCls}
            />
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* LOWER DARK MAROON BODY BAND                                           */}
      {/* ===================================================================== */}
      <div className="mx-2 mb-3 bg-[#5E1919] border border-slate-700 rounded-md px-3 py-3 text-xs space-y-3">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* LEFT: Description : + 8 Ruled White Lines (6 cols) */}
          <div className="lg:col-span-6 space-y-1.5">
            <div className="grid grid-cols-[84px_1fr] gap-2 items-start">
              <div className="space-y-1">
                <div className={cnLabelCls}>Description :</div>
                <div className="pt-1">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Description Preset"
                    value=""
                    onChange={(preset) => {
                      if (!preset) return;
                      const firstEmpty = descLines.findIndex((l) => !l.trim());
                      updateDescLine(firstEmpty >= 0 ? firstEmpty : 0, preset);
                    }}
                    selectedValues={p.multiFieldValues.cn_desc || []}
                    onChangeSelectedValues={(vals) =>
                      p.onChangeMultiFieldValues('cn_desc', vals)
                    }
                    options={p.descriptionOptions}
                    storageKey="drc_cn_desc_opts"
                    placeholder="+Preset..."
                    inputClassName="!h-[20px] !min-h-[20px] !py-0 !px-1 !text-[10px] !bg-white !text-black"
                  />
                </div>
              </div>

              <div className="bg-white border border-slate-600 divide-y divide-slate-400">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((lineIdx) => (
                  <input
                    key={lineIdx}
                    type="text"
                    aria-label={`Description Line ${lineIdx + 1}`}
                    value={descLines[lineIdx]}
                    onChange={(e) => updateDescLine(lineIdx, e.target.value)}
                    placeholder={
                      lineIdx === 0
                        ? 'Enter credit/debit note reason or adjustment details...'
                        : ''
                    }
                    className="w-full h-[21px] px-1.5 text-[11px] font-semibold text-black bg-white focus:outline-none focus:bg-amber-50"
                  />
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT: NGST Value, Taxable Value, SGST/CGST/IGST % & Amount, Total Amount (6 cols) */}
          <div className="lg:col-span-6 space-y-1.5">
            {/* NGST Value */}
            <div className="grid grid-cols-[1fr_118px_150px] items-center gap-1.5">
              <div />
              <div className={cnLabelCls}>NGST Value</div>
              <input
                type="number"
                min={0}
                step="0.01"
                aria-label="NGST Value"
                value={p.ngstValue}
                onChange={(e) => p.setNgstValue(e.target.value)}
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>

            {/* Taxable value */}
            <div className="grid grid-cols-[1fr_118px_150px] items-center gap-1.5">
              <div />
              <div className={cnLabelCls}>Taxable value :</div>
              <input
                type="number"
                min={0}
                step="0.01"
                aria-label="Taxable value"
                value={p.taxableSubtotal}
                onChange={(e) =>
                  p.onChangeTaxableValue(Math.max(0, Number(e.target.value) || 0))
                }
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>

            {/* SGST % & Amount */}
            <div className="grid grid-cols-[78px_90px_118px_1fr] items-center gap-1.5">
              <div className={cnLabelCls}>SGST % :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="SGST Percentage"
                value={sgstPctVal}
                onChange={(val) => handleTaxPctChange('sgst', val)}
                selectedValues={p.multiFieldValues.cn_sgstPct || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_sgstPct', vals)}
                options={gstPctOptions}
                storageKey="drc_cn_sgst_opts"
                inputClassName={`${cnMultiInputCls} font-mono-num text-right`}
              />
              <div className={cnLabelCls}>SGST. Amount :</div>
              <input
                type="text"
                readOnly
                value={p.sgstAmt.toFixed(2)}
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>

            {/* CGST % & Amount */}
            <div className="grid grid-cols-[78px_90px_118px_1fr] items-center gap-1.5">
              <div className={cnLabelCls}>CGST % :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="CGST Percentage"
                value={cgstPctVal}
                onChange={(val) => handleTaxPctChange('cgst', val)}
                selectedValues={p.multiFieldValues.cn_cgstPct || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_cgstPct', vals)}
                options={gstPctOptions}
                storageKey="drc_cn_cgst_opts"
                inputClassName={`${cnMultiInputCls} font-mono-num text-right`}
              />
              <div className={cnLabelCls}>CGST Amount :</div>
              <input
                type="text"
                readOnly
                value={p.cgstAmt.toFixed(2)}
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>

            {/* IGST % & Amount */}
            <div className="grid grid-cols-[78px_90px_118px_1fr] items-center gap-1.5">
              <div className={cnLabelCls}>IGST % :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="IGST Percentage"
                value={igstPctVal}
                onChange={(val) => handleTaxPctChange('igst', val)}
                selectedValues={p.multiFieldValues.cn_igstPct || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_igstPct', vals)}
                options={gstPctOptions}
                storageKey="drc_cn_igst_opts"
                inputClassName={`${cnMultiInputCls} font-mono-num text-right`}
              />
              <div className={cnLabelCls}>IGST Amount :</div>
              <input
                type="text"
                readOnly
                value={p.igstAmt.toFixed(2)}
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>

            {/* Total Amount */}
            <div className="grid grid-cols-[1fr_118px_150px] items-center gap-1.5">
              <div />
              <div className={cnLabelCls}>Total Amount :</div>
              <input
                type="number"
                step="0.01"
                min={0}
                aria-label="Total Amount"
                value={
                  p.manualTotalOverride !== null
                    ? p.manualTotalOverride
                    : combinedTotalAmt.toFixed(2)
                }
                onChange={(e) => {
                  const raw = e.target.value;
                  if (!raw.trim()) p.setManualTotalOverride(null);
                  else p.setManualTotalOverride(raw);
                }}
                className={`${cnInputCls} font-mono-num text-right`}
              />
            </div>
          </div>
        </div>

        {/* BOTTOM ALIGNED: Note Status + Print GST Exemption Note (Y/N) + Save (Y/N) + Print [Y/N] */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1 items-center">
          <div className="lg:col-span-5" />
          <div className="lg:col-span-7 space-y-1.5">
            <div className="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <div className={cnLabelCls}>Note Status</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Note Status"
                value={p.billStatusText}
                onChange={p.onChangeBillStatusText}
                selectedValues={p.multiFieldValues.cn_status || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_status', vals)}
                options={[
                  'Unpaid',
                  'Partial',
                  'Paid',
                  'ISSUED',
                  'FINALIZED',
                  'DRAFT',
                  'SETTLED',
                  'REVERSED',
                ]}
                storageKey="drc_cn_status_opts"
                uppercase
                placeholder=""
                inputClassName={cnMultiInputCls}
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              <div className="flex items-center gap-1.5">
                <div className={cnLabelCls}>Print GST Exemption Note (Y/N) :</div>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Print GST Exemption Note Y/N"
                    value={p.gstExemptionNoteYn}
                    onChange={(v) => {
                      const up = v.trim().toUpperCase();
                      p.setGstExemptionNoteYn(up === 'Y' ? 'Y' : up === 'N' ? 'N' : '');
                    }}
                    selectedValues={p.multiFieldValues.cn_exempYn || []}
                    onChangeSelectedValues={(vals) =>
                      p.onChangeMultiFieldValues('cn_exempYn', vals)
                    }
                    options={['', 'N', 'Y']}
                    storageKey="drc_cn_exemp_opts"
                    uppercase
                    inputClassName={`${cnMultiInputCls} text-center`}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <div className={cnLabelCls}>Save (Y/N) :</div>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Save Y/N"
                    value={p.saveBillYn}
                    onChange={(v) =>
                      p.setSaveBillYn(v.trim().toUpperCase().startsWith('N') ? 'N' : 'Y')
                    }
                    selectedValues={p.multiFieldValues.cn_saveYn || []}
                    onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cn_saveYn', vals)}
                    options={['Y', 'N']}
                    storageKey="drc_cn_save_opts"
                    uppercase
                    inputClassName={`${cnMultiInputCls} text-center`}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <div className={cnLabelCls}>Print [Y/N] :</div>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Print Y/N"
                    value={p.printBillPdfYn}
                    onChange={(v) =>
                      p.setPrintBillPdfYn(v.trim().toUpperCase().startsWith('Y') ? 'Y' : 'N')
                    }
                    selectedValues={p.multiFieldValues.cn_printYn || []}
                    onChangeSelectedValues={(vals) =>
                      p.onChangeMultiFieldValues('cn_printYn', vals)
                    }
                    options={['N', 'Y']}
                    storageKey="drc_cn_print_opts"
                    uppercase
                    inputClassName={`${cnMultiInputCls} text-center`}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* EXPANDABLE EXTRA ERP PANEL (PRESERVES ALL LINKED CNs / GST / NARRATION) */}
      {/* ===================================================================== */}
      {showExtraErpPanel && (
        <div className="bg-slate-50 border-t-2 border-[#3870B8] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-slate-800">Document Type:</span>
              <div className="w-44">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Document Type"
                  value={p.docKind}
                  onChange={(val) => {
                    if (val === 'Tax Invoice' || val === 'Debit Note' || val === 'Credit Note') {
                      p.onChangeDocKind(val);
                    }
                  }}
                  options={['Credit Note', 'Debit Note', 'Tax Invoice']}
                />
              </div>
              <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-white border border-slate-300 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={p.finalizeBill}
                  onChange={(e) => p.onChangeFinalizeBill(e.target.checked)}
                />
                Finalized [Y] (Unlocks linked Bilty/CNs on save)
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={p.onOpenScanStudio}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white font-bold cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Studio
              </button>
              {p.editingInvoiceId && (
                <button
                  type="button"
                  onClick={p.onResetInvoiceForm}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  New Credit Note
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-white p-3 rounded border border-slate-200">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Branch</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Branch"
                value={p.billedAtBranch}
                onChange={p.onChangeBilledAtBranch}
                options={p.branchOptions}
                uppercase
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Party GSTIN</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Party GSTIN"
                value={p.partyGstin}
                onChange={(v) => p.onChangePartyGstin(v.toUpperCase())}
                options={p.gstinOptions}
                uppercase
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">State Code</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Party State Code"
                value={p.partyStateCode}
                onChange={(val) => p.onChangePartyStateCode(val.split(' - ')[0].trim())}
                options={ALL_INDIA_STATES_DISTRICTS.map((st) => `${st.code} - ${st.name}`)}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Country</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Billing Country"
                value={p.billingCountry}
                onChange={(val) => {
                  if (
                    val === 'India' ||
                    val === 'Nepal' ||
                    val === 'Bangladesh' ||
                    val === 'Bhutan'
                  ) {
                    p.onChangeBillingCountry(val);
                  }
                }}
                options={['India', 'Nepal', 'Bangladesh', 'Bhutan']}
              />
            </div>

            <div className="md:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">Party Address</label>
              <input
                type="text"
                value={p.partyAddress}
                onChange={(e) => p.setPartyAddress(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Party PAN</label>
              <input
                type="text"
                value={p.partyPan}
                onChange={(e) => p.onChangePartyPan(e.target.value.toUpperCase())}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">GST Paid By</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="GST Paid By"
                value={p.gstPaidBy}
                onChange={(val) => {
                  if (
                    val === 'Consignee' ||
                    val === 'Consignor' ||
                    val === 'Transporter' ||
                    val === 'Others'
                  ) {
                    p.onChangeGstPaidBy(val);
                  }
                }}
                options={['Consignee', 'Consignor', 'Transporter', 'Others']}
              />
            </div>
          </div>

          {/* Linked Bilty / Freight Line Items */}
          <div className="bg-white p-3 rounded border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">
                Linked Bilty / Itemized Rows ({p.rows.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  p.setRows((prev) => [
                    ...prev,
                    {
                      cnNo: '',
                      cnDate: todayISO(),
                      vehicle: '',
                      from: 'KOLKATA',
                      to: '',
                      weight: 0,
                      packages: '',
                      rateType: 'Fixed',
                      ratePerMt: 0,
                      freight: 0,
                      description: p.creditDebitReason.split('\n')[0] || '',
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 text-blue-800 font-bold cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                Add Row
              </button>
            </div>
            <div className="space-y-1">
              {p.rows.map((r, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 items-center"
                >
                  <input
                    type="text"
                    value={r.cnNo}
                    onChange={(e) =>
                      p.setRows((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, cnNo: e.target.value.toUpperCase() } : row
                        )
                      )
                    }
                    placeholder="CN No"
                    className="px-2 py-1 border rounded font-mono-num"
                  />
                  <input
                    type="text"
                    value={r.vehicle}
                    onChange={(e) =>
                      p.setRows((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, vehicle: e.target.value.toUpperCase() } : row
                        )
                      )
                    }
                    placeholder="Vehicle"
                    className="px-2 py-1 border rounded font-mono-num uppercase"
                  />
                  <input
                    type="text"
                    value={r.description}
                    onChange={(e) =>
                      p.setRows((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, description: e.target.value } : row
                        )
                      )
                    }
                    placeholder="Description"
                    className="sm:col-span-2 px-2 py-1 border rounded"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={r.freight}
                    onChange={(e) =>
                      p.setRows((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? { ...row, freight: Math.max(0, Number(e.target.value) || 0) }
                            : row
                        )
                      )
                    }
                    placeholder="Freight ₹"
                    className="px-2 py-1 border rounded font-mono-num text-right"
                  />
                  {p.rows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => p.setRows((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-white p-3 rounded border border-slate-200">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Remarks"
                value={p.remarks}
                onChange={p.setRemarks}
                options={p.remarkOptions}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Bill Footnote</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Bill Footnote"
                value={p.billFootnote}
                onChange={p.setBillFootnote}
                options={p.footnoteOptions}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Print Copies &amp; Round-Off
              </label>
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Copy Count"
                    value={String(p.copyCount)}
                    onChange={(v) => {
                      const n = parseInt(v, 10);
                      if (n >= 1 && n <= 5) p.setCopyCount(n as BillCopyCount);
                    }}
                    options={[
                      '1 Copy (Original)',
                      '2 Copies (Original + Office)',
                      '4 Copies (All Copies)',
                    ]}
                  />
                </div>
                <label className="inline-flex items-center gap-1 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={p.autoRoundOff}
                    onChange={(e) => p.setAutoRoundOff(e.target.checked)}
                  />
                  Round ({p.roundOffAmt >= 0 ? '+' : ''}
                  {p.roundOffAmt.toFixed(2)})
                </label>
              </div>
            </div>
          </div>

          <div className="bg-blue-50/70 border border-blue-200 rounded p-2.5 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-blue-900">
                Voucher Narration ({amountToIndianWords(combinedTotalAmt)})
              </span>
              {p.narrationCustom && (
                <button
                  type="button"
                  onClick={p.onResetNarration}
                  className="text-[10px] font-bold text-blue-700 underline cursor-pointer"
                >
                  Reset Auto
                </button>
              )}
            </div>
            <input
              type="text"
              value={p.effectiveNarration}
              onChange={(e) => p.onChangeNarration(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-blue-300 bg-white"
            />
          </div>

          {p.againstInvoiceNo && (
            <div className="text-[11px] text-slate-700">
              Linked Original Invoice: <strong>{p.againstInvoiceNo}</strong> (Date:{' '}
              {p.againstBillDate ? formatDateDDMMYYYY(p.againstBillDate) : '—'} · Bill Amt: ₹
              {p.againstBillAmount || '0'})
            </div>
          )}
        </div>
      )}
    </div>
  );
};
