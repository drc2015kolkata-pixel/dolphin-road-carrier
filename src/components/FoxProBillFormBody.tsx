import React, { useState } from 'react';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Layers,
  Plus,
  RotateCcw,
  ScanLine,
  Split,
  Trash2,
  Truck,
} from 'lucide-react';
import {
  BillCopyCount,
  CompanyBankAccount,
  CompanySettings,
  ConsignmentNote,
  Invoice,
  InvoiceConsignmentRow,
  Party,
} from '../types/erp';
import {
  ALL_INDIA_STATES_DISTRICTS,
  addDropdownItem,
  deleteDropdownItem,
  editDropdownItem,
} from '../lib/dropdownMasterStore';
import {
  amountToIndianWords,
  formatDateDDMMYYYY,
  formatINR,
  roundPaise,
  todayISO,
} from '../lib/formatters';
import { GstinInputField } from './GstinInputField';
import {
  EntityQuickPreviewCard,
  formatPartyDetailsLine,
  RichEntityPicker,
} from './RichEntityPicker';
import { UnlimitedSearchMultiSelect } from './UnlimitedSearchMultiSelect';

interface TruckGroup {
  truckKey: string;
  truckLabel: string;
  cns: ConsignmentNote[];
  totalFreight: number;
  totalWeight: number;
}

export interface FoxProBillFormBodyProps {
  readOnly: boolean;
  company: CompanySettings;
  ownerUid: string;
  lastSavedInvoiceNo: string;
  onRecallLastBill: () => void;

  // Primary FoxPro Header Fields
  billedAtBranch: string;
  onChangeBilledAtBranch: (val: string) => void;
  branchOptions: string[];

  billId: string;
  onChangeBillId: (val: string) => void;
  onRecallByBillId: () => void;

  billedByCode: 'B' | 'P';
  onChangeBilledByCode: (val: 'B' | 'P') => void;

  invoiceDate: string;
  onChangeInvoiceDate: (val: string) => void;
  billDateInputRef: React.RefObject<HTMLInputElement | null>;

  partyName: string;
  onPartySelect: (name: string) => void;
  selectedInvPartyId: string;
  taxInvoiceCustomerParties: Party[];
  unbilledPartyCounts: Map<string, number>;
  onApplyPartyEntity: (p: Party) => void;
  partyOptions: string[];

  partyGstin: string;
  onChangePartyGstin: (val: string) => void;
  gstinOptions: string[];

  selectBiltyYn: 'Y' | 'N';
  onChangeSelectBiltyYn: (val: 'Y' | 'N') => void;
  onOpenBiltyModal: () => void;
  unbilledCnCount: number;
  validInvoiceRowsCount: number;

  finalizeBill: boolean;
  onChangeFinalizeBill: (val: boolean) => void;

  invoiceNo: string;
  onChangeInvoiceNo: (val: string) => void;
  onRecallByInvoiceNo: (trigger: 'enter' | 'blur' | 'click') => void;
  invoiceNoOptions: string[];

  // Rows Table
  rows: InvoiceConsignmentRow[];
  setRows: React.Dispatch<React.SetStateAction<InvoiceConsignmentRow[]>>;
  particularsOptions: string[];
  cnOptions: string[];
  freightSum: number;

  // Middle Ledger 9 Charges
  stCharges: string;
  setStCharges: (v: string) => void;
  collCharge: string;
  setCollCharge: (v: string) => void;
  loadingCharge: string;
  setLoadingCharge: (v: string) => void;
  unloadingCharges: string;
  setUnloadingCharges: (v: string) => void;
  insuranceCharge: string;
  setInsuranceCharge: (v: string) => void;
  surchargeAmt: string;
  setSurchargeAmt: (v: string) => void;
  fumigationCharge: string;
  setFumigationCharge: (v: string) => void;
  extraCharge: string;
  setExtraCharge: (v: string) => void;
  detentionCharges: string;
  setDetentionCharges: (v: string) => void;

  // Center GST & Remarks & Status
  remarks: string;
  setRemarks: (v: string) => void;
  remarkOptions: string[];
  remarksInputRef: React.RefObject<HTMLInputElement | null>;

  gstEnabledYn: 'Y' | 'N' | '';
  onChangeGstEnabledYn: (v: 'Y' | 'N' | '') => void;
  gstRate: number;
  setGstRate: (v: number) => void;
  effectiveGstRate: number;
  interstate: boolean;
  setInterstate: (v: boolean) => void;
  reverseCharge: boolean;
  setReverseCharge: (v: boolean) => void;
  isExportCountry: boolean;
  cgstAmt: number;
  sgstAmt: number;
  igstAmt: number;
  totalTax: number;

  billStatusText: string;
  onChangeBillStatusText: (v: string) => void;
  billStatusConfirmYn: 'Y' | 'N';
  onChangeBillStatusConfirmYn: (v: 'Y' | 'N') => void;

  // Right Totals
  taxableSubtotal: number;
  rawGrossBillAmount: number;
  grossBillAmount: number;
  manualTotalOverride: string | null;
  setManualTotalOverride: (v: string | null) => void;
  advanceReceived: string;
  setAdvanceReceived: (v: string) => void;

  // Footer Bank, Additional Notes, Footnotes, Save/Print Y/N
  availableBanks: CompanyBankAccount[];
  selectedBankId: string;
  setSelectedBankId: (id: string) => void;

  additionalNotesYn: 'Y' | 'N';
  setAdditionalNotesYn: (v: 'Y' | 'N') => void;
  additionalNotes: string;
  setAdditionalNotes: (v: string) => void;

  billFootnote: string;
  setBillFootnote: (v: string) => void;
  footnoteOptions: string[];

  saveBillYn: 'Y' | 'N';
  setSaveBillYn: (v: 'Y' | 'N') => void;
  printBillPdfYn: 'Y' | 'N';
  setPrintBillPdfYn: (v: 'Y' | 'N') => void;

  // Multi-Select Companion State Map (unlimited multi-value selections preserved)
  multiFieldValues: Record<string, string[]>;
  onChangeMultiFieldValues: (fieldKey: string, vals: string[]) => void;

  // Advanced ERP Panel Props (inside Additional Notes Y/N == 'Y')
  editingInvoiceId: string | null;
  onResetInvoiceForm: () => void;
  invDivision: 'FTL' | 'LOGISTICS';
  setInvDivision: (v: 'FTL' | 'LOGISTICS') => void;
  autoAtomicInvoice: boolean;
  setAutoAtomicInvoice: (v: boolean) => void;
  docKind: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
  onChangeDocKind: (v: 'Tax Invoice' | 'Credit Note' | 'Debit Note') => void;
  againstInvoiceId: string;
  againstInvoiceNo: string;
  setAgainstInvoiceNo: (v: string) => void;
  creditDebitReason: string;
  setCreditDebitReason: (v: string) => void;
  allTaxInvoices: Invoice[];
  onApplyOriginalInvoiceLink: (inv: Invoice) => void;

  onOpenScanStudio: () => void;
  showCnPicker: boolean;
  onToggleCnPicker: () => void;
  pickerConsignmentsCount: number;
  directBillSearch: string;
  setDirectBillSearch: (v: string) => void;
  onDirectBillSearch: () => void;

  partyAddress: string;
  setPartyAddress: (v: string) => void;
  partyPinCode: string;
  setPartyPinCode: (v: string) => void;
  billingCountry: 'India' | 'Nepal' | 'Bangladesh' | 'Bhutan';
  onChangeBillingCountry: (v: 'India' | 'Nepal' | 'Bangladesh' | 'Bhutan') => void;
  partyStateCode: string;
  onChangePartyStateCode: (v: string) => void;
  partyPan: string;
  onChangePartyPan: (v: string) => void;
  creditDays: number;
  onChangeCreditDays: (v: number) => void;
  dueDate: string;
  setDueDate: (v: string) => void;
  poWorkOrderNo: string;
  setPoWorkOrderNo: (v: string) => void;
  sac: string;
  setSac: (v: string) => void;
  gstPaidBy: 'Consignee' | 'Consignor' | 'Transporter' | 'Others';
  onChangeGstPaidBy: (v: 'Consignee' | 'Consignor' | 'Transporter' | 'Others') => void;

  effectiveInvoiceExpenses: string[];
  invExpenseHead: string;
  setInvExpenseHead: (v: string) => void;
  invExpenseAmt: string;
  setInvExpenseAmt: (v: string) => void;
  onApplyInvoiceExpenseHead: () => void;

  advanceMode: string;
  setAdvanceMode: (v: string) => void;
  fullPaymentReceived: boolean;
  setFullPaymentReceived: (v: boolean) => void;
  fullPaymentMode: string;
  setFullPaymentMode: (v: string) => void;
  effectivePaymentModes: string[];

  tdsRatePct: number;
  setTdsRatePct: (v: number) => void;
  manualTdsAmount: string | null;
  setManualTdsAmount: (v: string | null) => void;
  tdsAmtNum: number;
  netReceivableAfterTds: number;
  netBalanceAfterAdvance: number;
  advRecNum: number;

  autoRoundOff: boolean;
  setAutoRoundOff: (v: boolean) => void;
  roundOffAmt: number;
  computedGrossBillAmount: number;
  hasManualTotalOverride: boolean;
  grandTotal: number;

  includeAnnexure: boolean;
  setIncludeAnnexure: (v: boolean) => void;
  copyCount: BillCopyCount;
  setCopyCount: (v: BillCopyCount) => void;

  effectiveNarration: string;
  narrationCustom: boolean;
  onResetNarration: () => void;
  onChangeNarration: (v: string) => void;

  selectedPartySavedInvoices: Invoice[];
  selectedPartyUnbilledCns: ConsignmentNote[];
  selectedPartyBilledCns: ConsignmentNote[];
  partyUnbilledTruckGroups: TruckGroup[];
  batchSavingTrucks: boolean;
  onGenerateSeparateInvoicesPerTruck: () => void;
  onLoadInvoiceForEdit: (inv: Invoice) => void;
  onLoadTruckGroupIntoInvoice: (cns: ConsignmentNote[], label: string) => void;
  divideFreightMap: Record<string, string>;
  setDivideFreightMap: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onDivideTruckGroupFreight: (
    cns: ConsignmentNote[],
    label: string,
    rawTotal: string,
    mode: 'equal' | 'weight'
  ) => void;
  busyCnActionId: string | null;
  rectifyPartyMap: Record<string, string>;
  setRectifyPartyMap: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onRectifyUnbilledCnParty: (cn: ConsignmentNote, nextParty: string) => void;
  editCnFreightMap: Record<string, string>;
  setEditCnFreightMap: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onSaveUnbilledCnFreight: (cn: ConsignmentNote, rawAmt: string) => void;
  mergedAllInvoices: Invoice[];
  onPasteSavedCN: (cn: ConsignmentNote) => void;

  invValidationError: string | null;
  scanMsg: string | null;
  onPressTabToSave: () => void;
}

const fpLabelCls =
  'bg-[#4B4D36] text-white text-[11px] font-bold px-1.5 py-0.5 leading-tight whitespace-nowrap flex items-center justify-end shrink-0';

const fpInputCls =
  'w-full h-[22px] bg-white border border-slate-400 px-1.5 text-[11px] font-bold text-black focus:outline-none focus:ring-1 focus:ring-blue-700';

const fpMultiSelectInputCls =
  '!h-[22px] !min-h-[22px] !py-0 !px-1.5 !rounded-none !border !border-slate-400 !bg-white !text-[11px] !font-bold !text-black';

export const FoxProBillFormBody: React.FC<FoxProBillFormBodyProps> = (p) => {
  const [showFullCnColumns, setShowFullCnColumns] = useState(false);

  const selectedBank =
    p.availableBanks.find((b) => b.id === p.selectedBankId) || p.availableBanks[0];

  const totalWeightSum = p.rows.reduce((s, r) => s + Number(r.weight || 0), 0);
  const extraChargesSum = roundPaise(
    Math.max(0, Number(p.stCharges) || 0) +
      Math.max(0, Number(p.collCharge) || 0) +
      Math.max(0, Number(p.loadingCharge) || 0) +
      Math.max(0, Number(p.unloadingCharges) || 0) +
      Math.max(0, Number(p.insuranceCharge) || 0) +
      Math.max(0, Number(p.surchargeAmt) || 0) +
      Math.max(0, Number(p.fumigationCharge) || 0) +
      Math.max(0, Number(p.extraCharge) || 0) +
      Math.max(0, Number(p.detentionCharges) || 0)
  );

  // Split Additional Notes into 4 visual lines matching the FoxPro 4-row box
  const rawNoteLines = (p.additionalNotes || '').split('\n');
  const noteLines = [
    rawNoteLines[0] ?? '',
    rawNoteLines[1] ?? '',
    rawNoteLines[2] ?? '',
    rawNoteLines[3] ?? '',
  ];
  const updateNoteLine = (idx: number, val: string) => {
    const next = [0, 1, 2, 3].map((i) => (i === idx ? val : noteLines[i] || ''));
    while (next.length > 0 && !next[next.length - 1].trim()) {
      next.pop();
    }
    p.setAdditionalNotes(next.join('\n'));
  };

  const bankOptionStrings = p.availableBanks.map(
    (b) => `${b.bankName}${b.accountNo ? ` (${b.accountNo})` : ''}`
  );
  const currentBankDisplay = selectedBank ? selectedBank.bankName : '';

  const gstPctOptions = ['0.00', '2.50', '5.00', '6.00', '9.00', '12.00', '18.00'];
  const sgstPctDisplay =
    p.isExportCountry || p.interstate ? '0.00' : (p.effectiveGstRate / 2).toFixed(2);
  const cgstPctDisplay =
    p.isExportCountry || p.interstate ? '0.00' : (p.effectiveGstRate / 2).toFixed(2);
  const igstPctDisplay =
    !p.isExportCountry && p.interstate ? p.effectiveGstRate.toFixed(2) : '';

  const ledgerCharges: Array<{
    label: string;
    value: string;
    onChange: (v: string) => void;
  }> = [
    { label: 'ST CHARGES', value: p.stCharges, onChange: p.setStCharges },
    { label: 'COLLECTION CHARGES', value: p.collCharge, onChange: p.setCollCharge },
    { label: 'LOADING CHARGES', value: p.loadingCharge, onChange: p.setLoadingCharge },
    { label: 'UNLOADING CHARGES', value: p.unloadingCharges, onChange: p.setUnloadingCharges },
    { label: 'INSURANCE CHARGES', value: p.insuranceCharge, onChange: p.setInsuranceCharge },
    { label: 'SURCHARGE', value: p.surchargeAmt, onChange: p.setSurchargeAmt },
    { label: 'FUMIGATION CHARGES', value: p.fumigationCharge, onChange: p.setFumigationCharge },
    { label: 'EXTRA CHARGES', value: p.extraCharge, onChange: p.setExtraCharge },
    { label: 'DETENTION CHARGES', value: p.detentionCharges, onChange: p.setDetentionCharges },
  ];

  const handleBankSelectByText = (val: string) => {
    const clean = val.trim().toLowerCase();
    const hit = p.availableBanks.find(
      (b) =>
        `${b.bankName} (${b.accountNo})`.toLowerCase() === clean ||
        b.bankName.toLowerCase() === clean ||
        b.accountNo.toLowerCase() === clean ||
        val.includes(b.accountNo)
    );
    if (hit) p.setSelectedBankId(hit.id);
  };

  const handleTaxPctSelect = (kind: 'sgst' | 'cgst' | 'igst', rawVal: string) => {
    const n = Math.max(0, Number(rawVal) || 0);
    if (kind === 'igst') {
      if (n > 0) {
        p.setInterstate(true);
        p.setGstRate(n);
        p.onChangeGstEnabledYn('Y');
      } else {
        p.setInterstate(false);
      }
    } else {
      if (n > 0) {
        p.setInterstate(false);
        p.setGstRate(Number((n * 2).toFixed(2)));
        p.onChangeGstEnabledYn('Y');
      } else if (!p.interstate) {
        p.setGstRate(0);
      }
    }
  };

  return (
    <div className="border-[3px] border-[#3870B8] bg-[#4B4D36] select-none shadow-md">
      {/* ===================================================================== */}
      {/* TOP FOXPRO WINDOW CAPTION BAR                                         */}
      {/* ===================================================================== */}
      <div className="bg-[#5B8FD6] border-b border-[#3870B8] px-2 py-1 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={p.onOpenBiltyModal}
          className="bg-[#7C2B2B] hover:bg-[#662222] text-white text-[11px] font-bold px-2 py-0.5 cursor-pointer"
          title="Press F2 or click to select Unbilled Bilty / CNs and other details"
        >
          &lt;Press F2 to Select and other details ({p.unbilledCnCount})
        </button>

        <div className="bg-[#6EA6DB] px-3 py-0.5 text-black font-extrabold italic underline text-sm tracking-wide uppercase">
          BILL ENTRY /EDIT SYSTEM
        </div>

        <div className="flex items-center gap-1">
          <span className="bg-[#4B4D36] text-white text-[11px] font-bold px-2 py-0.5">
            Last BILL
          </span>
          <button
            type="button"
            onClick={p.onRecallLastBill}
            title="Click to load Last Saved Bill"
            className="bg-white border border-slate-500 px-2 py-0.5 text-[11px] font-mono-num font-bold text-black hover:bg-amber-50 cursor-pointer min-w-[115px] text-left"
          >
            {p.lastSavedInvoiceNo || '—'}
          </button>
        </div>
      </div>

      {/* Inline Validation / Scan Alert Banner if needed */}
      {p.invValidationError && (
        <div className="px-3 py-1.5 bg-red-100 border-b border-red-400 text-xs font-bold text-red-900">
          {p.invValidationError}
        </div>
      )}
      {p.scanMsg && (
        <div className="px-3 py-1 bg-emerald-100 border-b border-emerald-400 text-[11px] font-bold text-emerald-950 flex items-center justify-between gap-2">
          <span>{p.scanMsg}</span>
          <button
            type="button"
            onClick={() => p.setAdditionalNotesYn(p.additionalNotesYn === 'Y' ? 'N' : 'Y')}
            className="px-2 py-0.5 bg-[#4B4D36] text-white text-[10px] font-bold cursor-pointer"
          >
            {p.additionalNotesYn === 'Y' ? 'Hide Extra ERP Panel' : 'Open Extra ERP Panel'}
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* BAND 1: YELLOW-OLIVE UPPER BLOCK                                      */}
      {/* ===================================================================== */}
      <div className="bg-[#C8C369] px-2 py-1.5 border-b border-[#8C8947] grid grid-cols-1 lg:grid-cols-12 gap-2 text-xs">
        {/* LEFT COLUMN (4 cols) */}
        <div className="lg:col-span-4 space-y-1">
          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>BRANCH</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Branch"
              value={p.billedAtBranch}
              onChange={p.onChangeBilledAtBranch}
              selectedValues={p.multiFieldValues.branch || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('branch', vals)}
              options={p.branchOptions}
              storageKey="drc_bill_branch_opts"
              uppercase
              placeholder="KOLKATA"
              inputClassName={fpMultiSelectInputCls}
            />
          </div>

          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Bill ID :</div>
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
              placeholder="146"
              className={`${fpInputCls} font-mono-num`}
            />
          </div>

          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>(B)ILTY/(N)O BILTY :</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Bilty or No Bilty Mode"
              value={p.billedByCode}
              onChange={(val) => {
                const up = val.trim().toUpperCase();
                p.onChangeBilledByCode(up === 'P' ? 'P' : 'B');
              }}
              selectedValues={p.multiFieldValues.billedBy || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('billedBy', vals)}
              options={['B', 'N', 'P']}
              storageKey="drc_bill_bycode_opts"
              uppercase
              inputClassName={`${fpMultiSelectInputCls} w-20`}
            />
          </div>

          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Bill Date</div>
            <input
              ref={p.billDateInputRef}
              type="date"
              required
              value={p.invoiceDate}
              onChange={(e) => p.onChangeInvoiceDate(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  p.onOpenBiltyModal();
                }
              }}
              className={`${fpInputCls} font-mono-num`}
            />
          </div>

          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Billing Party</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Billing Party"
              value={p.partyName}
              onChange={p.onPartySelect}
              selectedValues={p.multiFieldValues.party || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('party', vals)}
              options={p.partyOptions}
              storageKey="drc_bill_party_opts"
              required
              uppercase
              placeholder="Select / Search Billing Party..."
              inputClassName={fpMultiSelectInputCls}
            />
          </div>

          <div className="grid grid-cols-[128px_1fr] items-center gap-1">
            <div className={fpLabelCls}>G.S.T. No.</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Party GSTIN"
              value={p.partyGstin}
              onChange={(v) => p.onChangePartyGstin(v.toUpperCase())}
              selectedValues={p.multiFieldValues.gstin || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('gstin', vals)}
              options={p.gstinOptions}
              storageKey="drc_bill_gstin_opts"
              uppercase
              placeholder="19XXXXX..."
              inputClassName={`${fpMultiSelectInputCls} font-mono-num`}
            />
          </div>
        </div>

        {/* MIDDLE COLUMN (3 cols) */}
        <div className="lg:col-span-3 space-y-1">
          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Select (Y/N)</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Select Bilty Y/N"
              value={p.selectBiltyYn}
              onChange={(val) => {
                const up = val.trim().toUpperCase().startsWith('Y') ? 'Y' : 'N';
                p.onChangeSelectBiltyYn(up);
                if (up === 'Y') p.onOpenBiltyModal();
              }}
              selectedValues={p.multiFieldValues.selectYn || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('selectYn', vals)}
              options={['Y', 'N']}
              storageKey="drc_bill_selectyn_opts"
              uppercase
              inputClassName={`${fpMultiSelectInputCls} !w-14 text-center`}
            />
          </div>

          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>No of Bilty/Chlns :</div>
            <button
              type="button"
              onClick={p.onOpenBiltyModal}
              title="Click to select/add unbilled Bilty / CNs"
              className="h-[22px] w-16 bg-white border border-slate-400 px-1.5 text-[11px] font-mono-num font-bold text-black text-right hover:bg-amber-50 cursor-pointer"
            >
              {p.validInvoiceRowsCount}
            </button>
          </div>

          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Total Weight</div>
            <input
              type="text"
              readOnly
              value={totalWeightSum.toFixed(3)}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Freight Amt.</div>
            <input
              type="text"
              readOnly
              value={p.freightSum.toFixed(2)}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Finalize Bill (Y/N) :</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Finalize Bill Y/N"
              value={p.finalizeBill ? 'Y' : 'N'}
              onChange={(val) => p.onChangeFinalizeBill(val.trim().toUpperCase().startsWith('Y'))}
              selectedValues={p.multiFieldValues.finalizeYn || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('finalizeYn', vals)}
              options={['Y', 'N']}
              storageKey="drc_bill_finalizeyn_opts"
              uppercase
              inputClassName={`${fpMultiSelectInputCls} !w-14 text-center`}
            />
          </div>

          <div className="grid grid-cols-[118px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Bill Number.</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Bill Number"
              value={p.invoiceNo}
              onChange={(val) => {
                p.onChangeInvoiceNo(val.toUpperCase());
              }}
              selectedValues={p.multiFieldValues.invoiceNo || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('invoiceNo', vals)}
              options={p.invoiceNoOptions}
              storageKey="drc_bill_number_opts"
              required
              uppercase
              placeholder="KOL/146/26-27"
              inputClassName={`${fpMultiSelectInputCls} font-mono-num`}
            />
          </div>
        </div>

        {/* RIGHT AREA: Particulars | Weight | Chg. Wt | Rate GRID (5 cols) */}
        <div className="lg:col-span-5 flex flex-col justify-between bg-[#BDB960] border border-[#969244] p-1">
          <div>
            {/* FoxPro Blue Box Column Headers */}
            <div className="grid grid-cols-[1fr_64px_64px_72px_auto] items-center gap-1 pb-1 border-b border-[#8C8947]">
              <div className="flex items-center gap-1">
                <span className="bg-[#2D6EC0] text-black font-extrabold underline text-[11px] px-1.5 py-0.5">
                  Particulars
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
                        description: '',
                      },
                    ])
                  }
                  className="bg-[#4B4D36] hover:bg-[#3A3C29] text-white text-[10px] font-bold px-1.5 py-0.5 cursor-pointer"
                  title="Add another Bilty / Particulars row"
                >
                  +Row
                </button>
                <button
                  type="button"
                  onClick={() => setShowFullCnColumns((v) => !v)}
                  className="bg-[#3870B8] hover:bg-[#2A5A98] text-white text-[10px] font-bold px-1.5 py-0.5 cursor-pointer"
                  title="Show/Hide full CN No, Vehicle, Route, Date & Rate Mode fields"
                >
                  {showFullCnColumns ? 'Compact' : 'CN Details'}
                </button>
              </div>
              <span className="bg-[#2D6EC0] text-black font-extrabold underline text-[11px] px-1.5 py-0.5 text-right">
                Weight
              </span>
              <span className="bg-[#2D6EC0] text-black font-extrabold underline text-[11px] px-1.5 py-0.5 text-right">
                Chg. Wt
              </span>
              <span className="bg-[#2D6EC0] text-black font-extrabold underline text-[11px] px-1.5 py-0.5 text-right">
                Rate
              </span>
              <span className="w-5" />
            </div>

            {/* Inline Bilty Rows */}
            <div className="max-h-[126px] overflow-y-auto space-y-1 pt-1">
              {p.rows.map((row, idx) => (
                <div key={idx} className="space-y-0.5">
                  <div className="grid grid-cols-[1fr_64px_64px_72px_auto] items-center gap-1">
                    <div className="min-w-0">
                      <UnlimitedSearchMultiSelect
                        ariaLabel={`Particulars Row ${idx + 1}`}
                        value={row.cnNo ? `${row.cnNo}${row.description ? ` · ${row.description}` : ''}` : row.description}
                        onChange={(val) => {
                          const splitIdx = val.indexOf('·');
                          if (splitIdx > 0) {
                            const cnPart = val.slice(0, splitIdx).trim();
                            const descPart = val.slice(splitIdx + 1).trim();
                            p.setRows((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, cnNo: cnPart, description: descPart } : r
                              )
                            );
                          } else {
                            p.setRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                            );
                          }
                        }}
                        selectedValues={p.multiFieldValues[`row_part_${idx}`] || []}
                        onChangeSelectedValues={(vals) =>
                          p.onChangeMultiFieldValues(`row_part_${idx}`, vals)
                        }
                        options={p.particularsOptions}
                        storageKey="drc_bill_particulars_opts"
                        placeholder="CN / Goods Particulars..."
                        inputClassName={fpMultiSelectInputCls}
                      />
                    </div>
                    <input
                      type="number"
                      min={0}
                      step="0.001"
                      aria-label={`Weight Row ${idx + 1}`}
                      value={row.weight}
                      onChange={(e) => {
                        const w = Math.max(0, Number(e.target.value) || 0);
                        p.setRows((prev) =>
                          prev.map((r, i) => {
                            if (i !== idx) return r;
                            const autoFreight =
                              r.rateType === 'Per Ton' && w > 0 && (r.ratePerMt || 0) > 0
                                ? Math.round(w * r.ratePerMt * 100) / 100
                                : r.freight;
                            return { ...r, weight: w, freight: autoFreight };
                          })
                        );
                      }}
                      className={`${fpInputCls} font-mono-num text-right`}
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      aria-label={`Rate Per MT / Charge Weight Row ${idx + 1}`}
                      value={row.ratePerMt}
                      onChange={(e) => {
                        const rate = Math.max(0, Number(e.target.value) || 0);
                        p.setRows((prev) =>
                          prev.map((r, i) => {
                            if (i !== idx) return r;
                            const autoFreight =
                              r.rateType === 'Per Ton' && (r.weight || 0) > 0 && rate > 0
                                ? Math.round(r.weight * rate * 100) / 100
                                : r.freight;
                            return { ...r, ratePerMt: rate, freight: autoFreight };
                          })
                        );
                      }}
                      className={`${fpInputCls} font-mono-num text-right`}
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      aria-label={`Freight Amount Row ${idx + 1}`}
                      value={row.freight}
                      onChange={(e) => {
                        const fr = Math.max(0, Number(e.target.value) || 0);
                        p.setRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, freight: fr } : r))
                        );
                      }}
                      className={`${fpInputCls} font-mono-num text-right`}
                    />
                    {p.rows.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => p.setRows((prev) => prev.filter((_, i) => i !== idx))}
                        className="w-5 h-[22px] flex items-center justify-center bg-rose-700 hover:bg-rose-800 text-white cursor-pointer"
                        title="Delete Row"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    ) : (
                      <span className="w-5" />
                    )}
                  </div>

                  {/* Expanded Full CN Editor Row */}
                  {showFullCnColumns && (
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 bg-white/75 p-1 border border-[#8C8947] text-[10px]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel={`CN No Row ${idx + 1}`}
                        value={row.cnNo}
                        onChange={(v) =>
                          p.setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, cnNo: v.toUpperCase() } : r))
                          )
                        }
                        selectedValues={p.multiFieldValues[`row_cn_${idx}`] || []}
                        onChangeSelectedValues={(vals) =>
                          p.onChangeMultiFieldValues(`row_cn_${idx}`, vals)
                        }
                        options={p.cnOptions}
                        storageKey="drc_bill_cnno_opts"
                        placeholder="CN/LR No"
                        uppercase
                        inputClassName="!h-[20px] !min-h-[20px] !py-0 !px-1 !text-[10px] font-mono-num"
                      />
                      <input
                        type="date"
                        value={row.cnDate}
                        onChange={(e) =>
                          p.setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, cnDate: e.target.value } : r))
                          )
                        }
                        className="h-[20px] px-1 border border-slate-400 bg-white text-[10px] font-mono-num"
                      />
                      <input
                        type="text"
                        value={row.vehicle}
                        onChange={(e) =>
                          p.setRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, vehicle: e.target.value.toUpperCase() } : r
                            )
                          )
                        }
                        placeholder="Vehicle No"
                        className="h-[20px] px-1 border border-slate-400 bg-white text-[10px] font-mono-num uppercase"
                      />
                      <input
                        type="text"
                        value={row.from}
                        onChange={(e) =>
                          p.setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, from: e.target.value } : r))
                          )
                        }
                        placeholder="From"
                        className="h-[20px] px-1 border border-slate-400 bg-white text-[10px]"
                      />
                      <input
                        type="text"
                        value={row.to}
                        onChange={(e) =>
                          p.setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, to: e.target.value } : r))
                          )
                        }
                        placeholder="To"
                        className="h-[20px] px-1 border border-slate-400 bg-white text-[10px]"
                      />
                      <UnlimitedSearchMultiSelect
                        ariaLabel={`Rate Type Row ${idx + 1}`}
                        value={row.rateType || 'Fixed'}
                        onChange={(val) => {
                          const rt = val === 'Per Ton' ? 'Per Ton' : 'Fixed';
                          p.setRows((prev) =>
                            prev.map((r, i) => {
                              if (i !== idx) return r;
                              const autoFreight =
                                rt === 'Per Ton' && (r.weight || 0) > 0 && (r.ratePerMt || 0) > 0
                                  ? Math.round(r.weight * r.ratePerMt * 100) / 100
                                  : r.freight;
                              return { ...r, rateType: rt, freight: autoFreight };
                            })
                          );
                        }}
                        selectedValues={p.multiFieldValues[`row_rt_${idx}`] || []}
                        onChangeSelectedValues={(vals) =>
                          p.onChangeMultiFieldValues(`row_rt_${idx}`, vals)
                        }
                        options={['Fixed', 'Per Ton']}
                        inputClassName="!h-[20px] !min-h-[20px] !py-0 !px-1 !text-[10px]"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between pt-1 border-t border-[#969244] text-[10px] font-bold text-slate-900">
            <span>Rows: {p.rows.length}</span>
            <button
              type="button"
              onClick={p.onOpenBiltyModal}
              className="underline text-[#0D47A1] cursor-pointer"
            >
              Recall / Attach Unbilled Bilty (F2)
            </button>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* BAND 2: SALMON / ROSE MIDDLE BODY                                     */}
      {/* ===================================================================== */}
      <div className="bg-[#C9717F] px-2 py-1.5 border-b border-[#8F4753] grid grid-cols-1 lg:grid-cols-12 gap-2.5 text-xs">
        {/* LEFT LEDGER: 9 ITEMIZED CHARGES (4 cols) */}
        <div className="lg:col-span-4 space-y-0.5">
          <div className="grid grid-cols-[1fr_105px] items-center gap-1 px-0.5 pb-0.5 text-[11px] font-bold text-white/95">
            <span>Description</span>
            <span className="text-right">Amount</span>
          </div>
          {ledgerCharges.map((chg) => (
            <div key={chg.label} className="grid grid-cols-[1fr_105px] items-center gap-1">
              <div className="bg-[#8E4B56] text-[#1A0D0F] text-[10px] font-extrabold px-1.5 h-[21px] flex items-center">
                {chg.label}
              </div>
              <input
                type="number"
                min={0}
                step="0.01"
                aria-label={chg.label}
                value={chg.value}
                onChange={(e) => chg.onChange(e.target.value)}
                className="w-full h-[21px] bg-white border border-slate-500 px-1.5 text-[11px] font-mono-num font-bold text-black text-right focus:outline-none"
              />
            </div>
          ))}
          <div className="grid grid-cols-[1fr_105px] items-center gap-1 pt-0.5">
            <div />
            <input
              type="text"
              readOnly
              value={extraChargesSum.toFixed(2)}
              aria-label="Other Charges Subtotal"
              className="w-full h-[21px] bg-white border border-slate-600 px-1.5 text-[11px] font-mono-num font-bold text-black text-right"
            />
          </div>
        </div>

        {/* CENTER COLUMN: Press Tab to Save, End Remarks, GST %, Bill Status (5 cols) */}
        <div className="lg:col-span-5 flex flex-col justify-between space-y-1.5">
          <div className="space-y-1">
            <div>
              <button
                type="button"
                onClick={p.onPressTabToSave}
                disabled={p.readOnly}
                className="bg-[#D4D0C8] hover:bg-[#E2DFD7] border-2 border-t-white border-l-white border-r-slate-700 border-b-slate-700 px-3 py-1 text-[11px] font-bold text-black leading-tight cursor-pointer disabled:opacity-50"
              >
                Press Tab
                <br />
                to Save
              </button>
            </div>

            <div className="grid grid-cols-[88px_1fr] items-center gap-1">
              <div className={fpLabelCls}>End Remarks</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="End Remarks"
                value={p.remarks}
                onChange={p.setRemarks}
                selectedValues={p.multiFieldValues.remarks || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('remarks', vals)}
                options={p.remarkOptions}
                storageKey="drc_bill_remarks_opts"
                placeholder="Enter or select remarks..."
                inputClassName={fpMultiSelectInputCls}
              />
            </div>

            <div className="grid grid-cols-[88px_1fr] items-center gap-1">
              <div className={fpLabelCls}>GST (Y/N) :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="GST Enabled Y/N"
                value={p.gstEnabledYn}
                onChange={(val) => {
                  const up = val.trim().toUpperCase();
                  if (up === 'Y') p.onChangeGstEnabledYn('Y');
                  else if (up === 'N') p.onChangeGstEnabledYn('N');
                  else p.onChangeGstEnabledYn('');
                }}
                selectedValues={p.multiFieldValues.gstYn || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('gstYn', vals)}
                options={['Y', 'N', '']}
                uppercase
                inputClassName={`${fpMultiSelectInputCls} !w-14 text-center`}
              />
            </div>

            {/* SGST / CGST / IGST 2-column grid */}
            <div className="space-y-1 pt-0.5">
              <div className="grid grid-cols-[88px_90px_102px_1fr] items-center gap-1">
                <div className={fpLabelCls}>SGST % :</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="SGST Percentage"
                  value={sgstPctDisplay}
                  onChange={(val) => handleTaxPctSelect('sgst', val)}
                  selectedValues={p.multiFieldValues.sgstPct || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('sgstPct', vals)}
                  options={gstPctOptions}
                  inputClassName={`${fpMultiSelectInputCls} font-mono-num text-right`}
                />
                <div className={fpLabelCls}>SGST. Amount :</div>
                <input
                  type="text"
                  readOnly
                  value={p.sgstAmt.toFixed(2)}
                  className={`${fpInputCls} font-mono-num text-right`}
                />
              </div>

              <div className="grid grid-cols-[88px_90px_102px_1fr] items-center gap-1">
                <div className={fpLabelCls}>CGST % :</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="CGST Percentage"
                  value={cgstPctDisplay}
                  onChange={(val) => handleTaxPctSelect('cgst', val)}
                  selectedValues={p.multiFieldValues.cgstPct || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('cgstPct', vals)}
                  options={gstPctOptions}
                  inputClassName={`${fpMultiSelectInputCls} font-mono-num text-right`}
                />
                <div className={fpLabelCls}>CGST Amount :</div>
                <input
                  type="text"
                  readOnly
                  value={p.cgstAmt.toFixed(2)}
                  className={`${fpInputCls} font-mono-num text-right`}
                />
              </div>

              <div className="grid grid-cols-[88px_90px_102px_1fr] items-center gap-1">
                <div className={fpLabelCls}>IGST % :</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="IGST Percentage"
                  value={igstPctDisplay}
                  onChange={(val) => handleTaxPctSelect('igst', val)}
                  selectedValues={p.multiFieldValues.igstPct || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('igstPct', vals)}
                  options={gstPctOptions}
                  placeholder=""
                  inputClassName={`${fpMultiSelectInputCls} font-mono-num text-right`}
                />
                <div className={fpLabelCls}>IGST Amount :</div>
                <input
                  type="text"
                  readOnly
                  value={p.igstAmt.toFixed(2)}
                  className={`${fpInputCls} font-mono-num text-right`}
                />
              </div>
            </div>
          </div>

          <div className="space-y-1 pt-1">
            <div className="grid grid-cols-[88px_1fr] items-center gap-1">
              <div className={fpLabelCls}>Bill Status</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Bill Status"
                value={p.billStatusText}
                onChange={p.onChangeBillStatusText}
                selectedValues={p.multiFieldValues.billStatus || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('billStatus', vals)}
                options={[
                  'Unpaid',
                  'Partial',
                  'Paid',
                  'FINALIZED',
                  'DRAFT',
                  'SUBMITTED',
                  'DISPUTED',
                ]}
                storageKey="drc_bill_status_opts"
                uppercase
                placeholder=""
                inputClassName={fpMultiSelectInputCls}
              />
            </div>

            <div className="flex justify-center">
              <div className="w-10">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Bill Status Confirm Y/N"
                  value={p.billStatusConfirmYn}
                  onChange={(val) =>
                    p.onChangeBillStatusConfirmYn(
                      val.trim().toUpperCase().startsWith('N') ? 'N' : 'Y'
                    )
                  }
                  selectedValues={p.multiFieldValues.statusConfirm || []}
                  onChangeSelectedValues={(vals) =>
                    p.onChangeMultiFieldValues('statusConfirm', vals)
                  }
                  options={['Y', 'N']}
                  uppercase
                  inputClassName={`${fpMultiSelectInputCls} text-center`}
                />
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT SUMMARY STACK (3 cols) */}
        <div className="lg:col-span-3 flex flex-col justify-center space-y-1.5">
          <div className="grid grid-cols-[120px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Taxable value :</div>
            <input
              type="text"
              readOnly
              value={p.taxableSubtotal.toFixed(2)}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="grid grid-cols-[120px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Total Charges :</div>
            <input
              type="text"
              readOnly
              value={p.rawGrossBillAmount.toFixed(2)}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="grid grid-cols-[120px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Total Bill Amount :</div>
            <input
              type="number"
              step="0.01"
              min={0}
              aria-label="Total Bill Amount"
              value={
                p.manualTotalOverride !== null
                  ? p.manualTotalOverride
                  : p.grossBillAmount.toFixed(2)
              }
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw.trim()) {
                  p.setManualTotalOverride(null);
                } else {
                  p.setManualTotalOverride(raw);
                }
              }}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>

          <div className="grid grid-cols-[120px_1fr] items-center gap-1">
            <div className={fpLabelCls}>Advance received:</div>
            <input
              type="number"
              step="0.01"
              min={0}
              aria-label="Advance received"
              value={p.advanceReceived}
              onChange={(e) => p.setAdvanceReceived(e.target.value)}
              className={`${fpInputCls} font-mono-num text-right`}
            />
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* BAND 3: DARK OLIVE / CHARCOAL FOOTER                                  */}
      {/* ===================================================================== */}
      <div className="bg-[#4B4D36] px-2 py-2 text-xs space-y-2">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
          {/* LEFT BANK BLOCK (4 cols) */}
          <div className="lg:col-span-4 space-y-1">
            <div className="grid grid-cols-[92px_1fr] items-center gap-1">
              <div className={fpLabelCls}>Bank Name</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Bank Name"
                value={currentBankDisplay}
                onChange={handleBankSelectByText}
                selectedValues={p.multiFieldValues.bank || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('bank', vals)}
                options={bankOptionStrings}
                storageKey="drc_bill_bank_opts"
                uppercase
                placeholder="Select Bank..."
                inputClassName={fpMultiSelectInputCls}
              />
            </div>

            <div className="grid grid-cols-[92px_1fr] items-start gap-1">
              <div className={fpLabelCls}>Bank Address</div>
              <div className="space-y-0.5">
                <input
                  type="text"
                  readOnly
                  value={(selectedBank?.branch || p.company.bankBranch || '').toUpperCase()}
                  className={fpInputCls}
                />
                <input
                  type="text"
                  readOnly
                  value={`SWIFT CODE- ${selectedBank?.swift || p.company.swift || 'PUNBINBBXXX'}`}
                  className={fpInputCls}
                />
              </div>
            </div>

            <div className="grid grid-cols-[92px_1fr] items-center gap-1">
              <div className={fpLabelCls}>Bank A/c No.</div>
              <input
                type="text"
                readOnly
                value={selectedBank?.accountNo || p.company.accountNo || ''}
                className={`${fpInputCls} font-mono-num`}
              />
            </div>

            <div className="grid grid-cols-[92px_1fr] items-center gap-1">
              <div className={fpLabelCls}>IFSC Code :</div>
              <input
                type="text"
                readOnly
                value={(selectedBank?.ifsc || p.company.ifsc || '').toUpperCase()}
                className={`${fpInputCls} font-mono-num uppercase`}
              />
            </div>
          </div>

          {/* MIDDLE NOTES BLOCK (4 cols) */}
          <div className="lg:col-span-4 space-y-1">
            <div className="flex items-center justify-center gap-1.5">
              <span className="text-white text-[12px] font-extrabold">
                Additional Notes (Y/N) :
              </span>
              <div className="w-12">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Additional Notes Y/N"
                  value={p.additionalNotesYn}
                  onChange={(val) =>
                    p.setAdditionalNotesYn(val.trim().toUpperCase().startsWith('Y') ? 'Y' : 'N')
                  }
                  selectedValues={p.multiFieldValues.addNotesYn || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('addNotesYn', vals)}
                  options={['N', 'Y']}
                  uppercase
                  inputClassName={`${fpMultiSelectInputCls} text-center`}
                />
              </div>
            </div>

            <div className="bg-white border border-slate-500 divide-y divide-slate-300">
              {[0, 1, 2, 3].map((lineIdx) => (
                <input
                  key={lineIdx}
                  type="text"
                  aria-label={`Additional Note Line ${lineIdx + 1}`}
                  value={noteLines[lineIdx]}
                  onChange={(e) => updateNoteLine(lineIdx, e.target.value)}
                  placeholder={lineIdx === 0 ? '1) INV- / Linked Bilty Notes...' : ''}
                  className="w-full h-[21px] px-1.5 text-[11px] font-bold text-black bg-white focus:outline-none focus:bg-amber-50"
                />
              ))}
            </div>
          </div>

          {/* RIGHT FOOTNOTES BLOCK (4 cols) */}
          <div className="lg:col-span-4 space-y-1">
            <div className="text-center text-white text-[12px] font-extrabold">
              BILL FOOTNOTES
            </div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Bill Footnotes"
              value={p.billFootnote}
              onChange={p.setBillFootnote}
              selectedValues={p.multiFieldValues.footnote || []}
              onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('footnote', vals)}
              options={p.footnoteOptions}
              storageKey="drc_bill_footnote_opts"
              multiline
              rows={4}
              placeholder="Select or type bill payment footnotes..."
              inputClassName="!min-h-[84px] !py-1 !px-1.5 !rounded-none !border !border-slate-500 !bg-white !text-[11px] !font-semibold !text-black leading-tight"
            />
          </div>
        </div>

        {/* BOTTOM CENTERED SAVE (Y/N) & PRINT / PDF [Y/N] */}
        <div className="flex flex-wrap items-center justify-center gap-6 pt-1 border-t border-[#5E6146]">
          <div className="flex items-center gap-2">
            <span className="text-white text-[12px] font-bold">Save (Y/N)</span>
            <div className="w-14">
              <UnlimitedSearchMultiSelect
                ariaLabel="Save Y/N"
                value={p.saveBillYn}
                onChange={(val) =>
                  p.setSaveBillYn(val.trim().toUpperCase().startsWith('N') ? 'N' : 'Y')
                }
                selectedValues={p.multiFieldValues.saveYn || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('saveYn', vals)}
                options={['Y', 'N']}
                uppercase
                inputClassName={`${fpMultiSelectInputCls} text-center`}
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-white text-[12px] font-bold">Print / PDF [Y/N] :</span>
            <div className="w-14">
              <UnlimitedSearchMultiSelect
                ariaLabel="Print / PDF Y/N"
                value={p.printBillPdfYn}
                onChange={(val) =>
                  p.setPrintBillPdfYn(val.trim().toUpperCase().startsWith('Y') ? 'Y' : 'N')
                }
                selectedValues={p.multiFieldValues.printYn || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('printYn', vals)}
                options={['N', 'Y']}
                uppercase
                inputClassName={`${fpMultiSelectInputCls} text-center`}
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => p.setAdditionalNotesYn(p.additionalNotesYn === 'Y' ? 'N' : 'Y')}
            className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-[#3870B8] hover:bg-[#2A5A98] text-white text-[11px] font-bold cursor-pointer"
          >
            {p.additionalNotesYn === 'Y' ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                Hide Additional ERP Panel
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                Show Additional ERP Settings, CN Groups &amp; TDS
              </>
            )}
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* EXPANDABLE ERP EXTRA FEATURES PANEL (Additional Notes Y/N === 'Y')    */}
      {/* Preserves 100% of old Credit/Debit Note, Country/PIN, TDS, Round-Off, */}
      {/* Expense Quick Adder, Truck CN Groups, Saved Bills & Narration tools   */}
      {/* ===================================================================== */}
      {p.additionalNotesYn === 'Y' && (
        <div className="bg-slate-50 border-t-2 border-[#3870B8] p-4 space-y-4 text-xs">
          {/* Quick Header Utilities */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-44">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Document Type"
                  value={p.docKind}
                  onChange={(val) => {
                    const nextKind =
                      val === 'Credit Note'
                        ? 'Credit Note'
                        : val === 'Debit Note'
                          ? 'Debit Note'
                          : 'Tax Invoice';
                    p.onChangeDocKind(nextKind);
                  }}
                  selectedValues={p.multiFieldValues.docKind || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('docKind', vals)}
                  options={['Tax Invoice', 'Credit Note', 'Debit Note']}
                />
              </div>
              <div className="w-44">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Invoice Division"
                  value={p.invDivision}
                  onChange={(val) => p.setInvDivision(val === 'LOGISTICS' ? 'LOGISTICS' : 'FTL')}
                  selectedValues={p.multiFieldValues.division || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('division', vals)}
                  options={['FTL', 'LOGISTICS']}
                />
              </div>
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-slate-300 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={p.autoAtomicInvoice}
                  onChange={(e) => p.setAutoAtomicInvoice(e.target.checked)}
                />
                Auto Atomic Serial
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                value={p.directBillSearch}
                onChange={(e) => p.setDirectBillSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    p.onDirectBillSearch();
                  }
                }}
                placeholder="Bill / CRN No Load..."
                className="w-36 px-2 py-1 rounded border border-slate-300 bg-white font-mono-num"
              />
              <button
                type="button"
                onClick={p.onDirectBillSearch}
                className="px-2.5 py-1 rounded bg-amber-300 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"
              >
                Load Bill
              </button>
              <button
                type="button"
                onClick={p.onOpenScanStudio}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Studio
              </button>
              <button
                type="button"
                onClick={p.onToggleCnPicker}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Quick Unbilled CNs ({p.pickerConsignmentsCount})
              </button>
              {p.editingInvoiceId && (
                <button
                  type="button"
                  onClick={p.onResetInvoiceForm}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Cancel Edit
                </button>
              )}
            </div>
          </div>

          {/* Credit / Debit Note Linker */}
          {p.docKind !== 'Tax Invoice' && (
            <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-extrabold text-amber-950 mb-1">
                  Link Original Tax Invoice *
                </label>
                <UnlimitedSearchMultiSelect
                  ariaLabel="Link Original Tax Invoice"
                  value={p.againstInvoiceNo}
                  onChange={(val) => {
                    const hit = p.allTaxInvoices.find(
                      (x) =>
                        x.invoiceNo === val ||
                        `${x.invoiceNo} · ${x.partyName}` === val
                    );
                    if (hit) p.onApplyOriginalInvoiceLink(hit);
                    else p.setAgainstInvoiceNo(val);
                  }}
                  selectedValues={p.multiFieldValues.againstInv || []}
                  onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('againstInv', vals)}
                  options={p.allTaxInvoices.map((x) => `${x.invoiceNo} · ${x.partyName}`)}
                  placeholder="Search Invoice No or Party..."
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-extrabold text-amber-950 mb-1">
                  Reason for {p.docKind} *
                </label>
                <input
                  type="text"
                  value={p.creditDebitReason}
                  onChange={(e) => p.setCreditDebitReason(e.target.value)}
                  placeholder="e.g. Rate Difference / Detention / GST Reversal"
                  className="w-full px-2.5 py-1.5 rounded border border-amber-400 bg-white font-semibold"
                />
              </div>
            </div>
          )}

          {/* Rich Party Picker, Address, PIN, Country, State Code, PAN, Credit Days, PO/WO, SAC */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-white p-3 rounded-lg border border-slate-200">
            <div className="md:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">
                Rich Party Search &amp; Quick Preview ({p.taxInvoiceCustomerParties.length})
              </label>
              <RichEntityPicker<Party>
                ariaLabel="Bill To Party Search"
                value={p.partyName}
                selectedId={p.selectedInvPartyId}
                onChangeText={p.onPartySelect}
                onSelectEntity={p.onApplyPartyEntity}
                items={p.taxInvoiceCustomerParties}
                maxResults={500}
                getId={(pt) => pt.id}
                getValue={(pt) => pt.name}
                getSearchText={(pt) =>
                  `${pt.name} ${pt.gstin || ''} ${pt.pan || ''} ${pt.address || ''} ${pt.phone || ''}`
                }
                renderTitle={(pt) => pt.name}
                renderBadge={(pt) => {
                  const unb = p.unbilledPartyCounts.get(pt.name.trim().toLowerCase()) || 0;
                  return unb > 0 ? `${unb} CN` : pt.partyType;
                }}
                renderDetails={(pt) => formatPartyDetailsLine(pt)}
                placeholder="Search Billing Party by Name, GSTIN, Address or Phone..."
                quickPreview={(() => {
                  const clean = p.partyName.trim().toLowerCase();
                  if (!clean) return null;
                  const matches = p.taxInvoiceCustomerParties.filter(
                    (pt) => pt.name.trim().toLowerCase() === clean
                  );
                  const resolved =
                    (p.selectedInvPartyId
                      ? p.taxInvoiceCustomerParties.find((pt) => pt.id === p.selectedInvPartyId)
                      : undefined) || matches[0];
                  return (
                    <EntityQuickPreviewCard
                      kind="party"
                      party={resolved}
                      duplicateCount={matches.length}
                      ambiguousSelected={matches.length > 1 && !p.selectedInvPartyId}
                    />
                  );
                })()}
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Party Address &amp; PIN
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={p.partyAddress}
                  onChange={(e) => p.setPartyAddress(e.target.value)}
                  placeholder="Address..."
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-slate-300"
                />
                <input
                  type="text"
                  maxLength={6}
                  value={p.partyPinCode}
                  onChange={(e) => p.setPartyPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="PIN"
                  className="w-20 px-2 py-1.5 rounded border border-emerald-300 bg-emerald-50/40 font-mono-num font-bold"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Billing Country</label>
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
                selectedValues={p.multiFieldValues.country || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('country', vals)}
                options={['India', 'Nepal', 'Bangladesh', 'Bhutan']}
              />
            </div>

            <div>
              <GstinInputField
                label={p.isExportCountry ? 'Party GSTIN (Optional)' : 'Validated GSTIN'}
                value={p.partyGstin}
                onChange={p.onChangePartyGstin}
                placeholder="19XXXXX..."
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">State Code</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Party State Code"
                value={p.partyStateCode}
                onChange={(val) => p.onChangePartyStateCode(val.split(' - ')[0].trim())}
                selectedValues={p.multiFieldValues.stateCode || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('stateCode', vals)}
                options={ALL_INDIA_STATES_DISTRICTS.map((st) => `${st.code} - ${st.name}`)}
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Party PAN</label>
              <input
                type="text"
                value={p.partyPan}
                onChange={(e) => p.onChangePartyPan(e.target.value.toUpperCase())}
                placeholder="ABCDE1234F"
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Credit Days</label>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={p.creditDays}
                  onChange={(e) =>
                    p.onChangeCreditDays(Math.max(0, Math.min(365, Number(e.target.value) || 0)))
                  }
                  className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono-num text-center"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Due Date</label>
                <input
                  type="date"
                  value={p.dueDate}
                  onChange={(e) => p.setDueDate(e.target.value)}
                  className="w-full px-1.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">PO / Work Order No.</label>
              <input
                type="text"
                value={p.poWorkOrderNo}
                onChange={(e) => p.setPoWorkOrderNo(e.target.value)}
                placeholder="Optional Customer PO"
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">SAC / HSN</label>
              <input
                type="text"
                value={p.sac}
                onChange={(e) => p.setSac(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Print Copies</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Print Copy Count"
                value={String(p.copyCount)}
                onChange={(v) => {
                  const n = parseInt(v, 10);
                  if (n >= 1 && n <= 5) p.setCopyCount(n as BillCopyCount);
                }}
                selectedValues={p.multiFieldValues.copyCount || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('copyCount', vals)}
                options={[
                  '1 Copy (Original)',
                  '2 Copies (Original + Office)',
                  '4 Copies (All Copies)',
                  '5 Copies (All + Accounts/POD)',
                ]}
              />
            </div>

            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={p.includeAnnexure}
                  onChange={(e) => p.setIncludeAnnexure(e.target.checked)}
                />
                Include Annexure Page
              </label>
            </div>
          </div>

          {/* GST Rules, Expense Head Quick Adder, TDS 194C, Round Off & Payment Settlement */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-white p-3 rounded-lg border border-slate-200">
            <div className="space-y-2.5">
              <p className="font-bold text-slate-900">AUTO-GST, RCM &amp; EXPENSE QUICK ADDER</p>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 font-medium">
                  <input
                    type="checkbox"
                    disabled={p.isExportCountry}
                    checked={!p.isExportCountry && p.reverseCharge}
                    onChange={(e) => p.setReverseCharge(e.target.checked)}
                  />
                  Reverse Charge (RCM)
                </label>
                <label className="inline-flex items-center gap-1.5 font-medium">
                  <input
                    type="checkbox"
                    disabled={p.isExportCountry}
                    checked={!p.isExportCountry && p.interstate}
                    onChange={(e) => p.setInterstate(e.target.checked)}
                  />
                  IGST (Interstate)
                </label>
                <div className="w-32">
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
                    selectedValues={p.multiFieldValues.gstPaidBy || []}
                    onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('gstPaidBy', vals)}
                    options={['Consignee', 'Consignor', 'Transporter', 'Others']}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-2 p-2 rounded bg-blue-50/70 border border-blue-200">
                <div className="flex-1 min-w-[160px]">
                  <label className="block text-[10px] font-bold text-blue-950 mb-0.5">
                    Invoice Expense Head (+Add/Edit/Multi)
                  </label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Invoice Expense Head"
                    value={p.invExpenseHead}
                    onChange={p.setInvExpenseHead}
                    selectedValues={p.multiFieldValues.expHead || []}
                    onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('expHead', vals)}
                    options={p.effectiveInvoiceExpenses}
                    onAddOption={(v) => addDropdownItem(p.ownerUid, p.company, 'invoiceExpenses', v)}
                    onEditOption={(o, n) =>
                      editDropdownItem(p.ownerUid, p.company, 'invoiceExpenses', o, n)
                    }
                    onDeleteOption={(v) =>
                      deleteDropdownItem(p.ownerUid, p.company, 'invoiceExpenses', v)
                    }
                  />
                </div>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={p.invExpenseAmt}
                  onChange={(e) => p.setInvExpenseAmt(e.target.value)}
                  placeholder="Amt ₹"
                  className="w-24 px-2 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                />
                <button
                  type="button"
                  onClick={p.onApplyInvoiceExpenseHead}
                  className="px-2.5 py-1.5 rounded bg-[#0D47A1] hover:bg-blue-900 text-white font-bold cursor-pointer"
                >
                  Apply Charge
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              <p className="font-bold text-slate-900">TDS u/s 194C, ROUND-OFF &amp; SETTLEMENT</p>
              <div className="grid grid-cols-3 gap-2 bg-indigo-50/60 p-2 rounded border border-indigo-200">
                <div>
                  <label className="block text-[10px] font-bold text-indigo-950">TDS %</label>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    step="0.1"
                    value={p.tdsRatePct}
                    onChange={(e) => {
                      p.setTdsRatePct(Math.max(0, Number(e.target.value) || 0));
                      p.setManualTdsAmount(null);
                    }}
                    className="w-full px-2 py-1 rounded border border-indigo-300 bg-white font-mono-num text-right"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-indigo-950">TDS ₹</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={p.manualTdsAmount !== null ? p.manualTdsAmount : p.tdsAmtNum}
                    onChange={(e) => p.setManualTdsAmount(e.target.value)}
                    className="w-full px-2 py-1 rounded border border-indigo-300 bg-white font-mono-num text-right font-bold"
                  />
                </div>
                <div className="text-right">
                  <span className="block text-[10px] font-bold text-indigo-900">Net After TDS</span>
                  <span className="text-sm font-extrabold font-mono-num text-indigo-800">
                    ₹ {formatINR(p.netReceivableAfterTds)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 items-end">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600">Adv Mode</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Advance Mode"
                    value={p.advanceMode}
                    onChange={p.setAdvanceMode}
                    selectedValues={p.multiFieldValues.advMode || []}
                    onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('advMode', vals)}
                    options={p.effectivePaymentModes}
                    onAddOption={(v) => addDropdownItem(p.ownerUid, p.company, 'paymentModes', v)}
                    onEditOption={(o, n) =>
                      editDropdownItem(p.ownerUid, p.company, 'paymentModes', o, n)
                    }
                    onDeleteOption={(v) =>
                      deleteDropdownItem(p.ownerUid, p.company, 'paymentModes', v)
                    }
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-600">Pay Mode</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Full Payment Mode"
                    value={p.fullPaymentMode}
                    onChange={p.setFullPaymentMode}
                    selectedValues={p.multiFieldValues.payMode || []}
                    onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('payMode', vals)}
                    options={p.effectivePaymentModes}
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 pb-1.5 font-bold text-emerald-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={p.fullPaymentReceived}
                    onChange={(e) => p.setFullPaymentReceived(e.target.checked)}
                  />
                  Full Paid Now
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200">
                <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={p.autoRoundOff}
                    onChange={(e) => p.setAutoRoundOff(e.target.checked)}
                  />
                  Round-Off ({p.roundOffAmt >= 0 ? '+' : ''}
                  {p.roundOffAmt.toFixed(2)})
                </label>
                <span className="font-bold text-[#0D47A1] font-mono-num">
                  Grand Total: ₹ {formatINR(p.grandTotal)}
                </span>
              </div>
              <p className="text-[11px] text-slate-600">{amountToIndianWords(p.grandTotal)}</p>
            </div>
          </div>

          {/* Voucher Narration */}
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-2.5 space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold text-blue-900 uppercase">
                Voucher Narration (Auto-Generated · Editable)
              </label>
              {p.narrationCustom && (
                <button
                  type="button"
                  onClick={p.onResetNarration}
                  className="text-[10px] font-bold text-blue-700 underline cursor-pointer"
                >
                  Reset Auto Narration
                </button>
              )}
            </div>
            <input
              type="text"
              value={p.effectiveNarration}
              onChange={(e) => p.onChangeNarration(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-blue-300 bg-white text-slate-800"
            />
          </div>

          {/* Party Saved Bills, Unbilled CN Vehicle Groups & Billed CN Records */}
          {p.partyName.trim() && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-indigo-700" />
                  <span className="font-extrabold text-indigo-950">
                    {p.partyName.trim()} — {p.selectedPartySavedInvoices.length} Saved Bill(s) ·{' '}
                    {p.selectedPartyUnbilledCns.length} Unbilled CN(s) ·{' '}
                    {p.selectedPartyBilledCns.length} Billed CN(s)
                  </span>
                </div>
                {p.docKind === 'Tax Invoice' &&
                  !p.editingInvoiceId &&
                  p.partyUnbilledTruckGroups.length > 1 &&
                  !p.readOnly && (
                    <button
                      type="button"
                      disabled={p.batchSavingTrucks}
                      onClick={p.onGenerateSeparateInvoicesPerTruck}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      {p.batchSavingTrucks
                        ? 'Generating...'
                        : `Generate ${p.partyUnbilledTruckGroups.length} Truck Invoices`}
                    </button>
                  )}
              </div>

              {p.selectedPartySavedInvoices.length > 0 && (
                <div className="bg-white border border-blue-200 rounded max-h-44 overflow-y-auto divide-y divide-slate-100">
                  {p.selectedPartySavedInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span>
                        <strong className="font-mono-num text-[#0D47A1]">{inv.invoiceNo}</strong> ·{' '}
                        {formatDateDDMMYYYY(inv.invoiceDate)} · ₹{formatINR(inv.grandTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => p.onLoadInvoiceForEdit(inv)}
                        className="px-2 py-0.5 rounded bg-[#0D47A1] text-white font-bold cursor-pointer"
                      >
                        {p.editingInvoiceId === inv.id ? 'Loaded' : 'Recall Bill'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {p.partyUnbilledTruckGroups.map((group) => {
                const isMultiCnTruck = group.cns.length > 1;
                const isDividing = p.busyCnActionId === `truck:${group.truckLabel}`;
                const divideVal =
                  p.divideFreightMap[group.truckKey] ?? String(group.totalFreight || '');
                return (
                  <div
                    key={group.truckKey}
                    className="rounded border border-indigo-200 bg-white overflow-hidden"
                  >
                    <div className="px-3 py-1.5 bg-slate-50 border-b flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono-num font-extrabold">
                        {group.truckLabel} ({group.cns.length} CN · ₹{formatINR(group.totalFreight)})
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isMultiCnTruck && !p.readOnly && (
                          <div className="flex items-center gap-1">
                            <Split className="w-3 h-3 text-amber-700" />
                            <input
                              type="number"
                              value={divideVal}
                              onChange={(e) =>
                                p.setDivideFreightMap((prev) => ({
                                  ...prev,
                                  [group.truckKey]: e.target.value,
                                }))
                              }
                              className="w-20 px-1.5 py-0.5 border rounded font-mono-num text-right"
                            />
                            <button
                              type="button"
                              disabled={isDividing}
                              onClick={() =>
                                p.onDivideTruckGroupFreight(
                                  group.cns,
                                  group.truckLabel,
                                  divideVal,
                                  'equal'
                                )
                              }
                              className="px-1.5 py-0.5 rounded bg-amber-600 text-white font-bold cursor-pointer"
                            >
                              Split Equal
                            </button>
                            <button
                              type="button"
                              disabled={isDividing}
                              onClick={() =>
                                p.onDivideTruckGroupFreight(
                                  group.cns,
                                  group.truckLabel,
                                  divideVal,
                                  'weight'
                                )
                              }
                              className="px-1.5 py-0.5 rounded bg-slate-800 text-white font-bold cursor-pointer"
                            >
                              By Wt
                            </button>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => p.onLoadTruckGroupIntoInvoice(group.cns, group.truckLabel)}
                          className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold cursor-pointer"
                        >
                          Load into Invoice
                        </button>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100">
                      {group.cns.map((cn) => {
                        const nextParty =
                          p.rectifyPartyMap[cn.id] ?? cn.billingPartyName ?? cn.consignorName ?? '';
                        const nextFreight =
                          p.editCnFreightMap[cn.id] ?? String(roundPaise(cn.totalFreight || 0));
                        return (
                          <div
                            key={cn.id}
                            className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                          >
                            <span>
                              <strong className="font-mono-num text-blue-900">{cn.cnNo}</strong> ·{' '}
                              {cn.fromCity} → {cn.toCity} ({Number(cn.nettWeight || 0).toFixed(2)}{' '}
                              MT)
                            </span>
                            {!p.readOnly && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <ArrowRightLeft className="w-3 h-3 text-indigo-600" />
                                <div className="w-44">
                                  <UnlimitedSearchMultiSelect
                                    ariaLabel={`Rectify Party ${cn.cnNo}`}
                                    value={nextParty}
                                    onChange={(val) =>
                                      p.setRectifyPartyMap((prev) => ({ ...prev, [cn.id]: val }))
                                    }
                                    options={p.partyOptions}
                                    inputClassName="!h-[22px] !min-h-[22px] !py-0 !text-[11px]"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => p.onRectifyUnbilledCnParty(cn, nextParty)}
                                  className="px-2 py-0.5 rounded bg-indigo-600 text-white font-bold cursor-pointer"
                                >
                                  Move
                                </button>
                                <input
                                  type="number"
                                  value={nextFreight}
                                  onChange={(e) =>
                                    p.setEditCnFreightMap((prev) => ({
                                      ...prev,
                                      [cn.id]: e.target.value,
                                    }))
                                  }
                                  className="w-20 px-1.5 py-0.5 border rounded font-mono-num text-right"
                                />
                                <button
                                  type="button"
                                  onClick={() => p.onSaveUnbilledCnFreight(cn, nextFreight)}
                                  className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold cursor-pointer"
                                >
                                  Save ₹
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {p.selectedPartyBilledCns.length > 0 && (
                <div className="bg-white border rounded max-h-36 overflow-y-auto divide-y">
                  {p.selectedPartyBilledCns.map((cn) => {
                    const linkedInv =
                      (cn.invoiceId
                        ? p.mergedAllInvoices.find((inv) => inv.id === cn.invoiceId)
                        : undefined) ||
                      p.mergedAllInvoices.find((inv) =>
                        (inv.consignmentRows || []).some(
                          (r) =>
                            (r.cnNo || '').trim().toUpperCase() === cn.cnNo.trim().toUpperCase()
                        )
                      );
                    return (
                      <div
                        key={cn.id}
                        className="px-3 py-1 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span>
                          <strong className="font-mono-num">{cn.cnNo}</strong> · {cn.truckNo} · ₹
                          {formatINR(cn.totalFreight)}
                        </span>
                        <div className="flex gap-1.5">
                          {linkedInv && (
                            <button
                              type="button"
                              onClick={() => p.onLoadInvoiceForEdit(linkedInv)}
                              className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold cursor-pointer"
                            >
                              Recall {linkedInv.invoiceNo}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => p.onPasteSavedCN(cn)}
                            className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-bold cursor-pointer"
                          >
                            + Use Row
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
