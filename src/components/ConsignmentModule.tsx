import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FilePlus2,
  Lock,
  Mail,
  MessageSquare,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Save,
  ScanLine,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Usb,
  X,
} from 'lucide-react';
import {
  CompanySettings,
  ConsignmentNote,
  Driver,
  DriveFolderName,
  EwbExtensionLog,
  ExtraEwayBill,
  ExtraInsuranceItem,
  ExtraTaxInvoice,
  Invoice,
  KantaSlipRow,
  LorryAdvanceRow,
  LorryHire,
  MultiDriverRow,
  MultiGoodsItem,
  MultiRoleEntityRow,
  MultiVehicleDetailRow,
  MultiWeightRow,
  Party,
  Vehicle,
} from '../types/erp';
import {
  amountToIndianWords,
  computeRateModeAmount,
  extractTrailingSerialNumber,
  formatDateDDMMYYYY,
  formatINR,
  getFyShortCode,
  isAllFinancialYears,
  makeSafeDocId,
  matchesSelectedFinancialYear,
  normalizeFyLabel,
  resolveSaveFinancialYear,
  roundPaise,
  todayISO,
  tryResolveFinancialYearFromDate,
} from '../lib/formatters';
import { computeLorryNetPayable } from './LorryHirePodModule';
import {
  DbfLatestSerialSummary,
  extractHighestBillAndCnFromRawDbf,
  loadRawDbfArchiveFromIdb,
} from '../lib/foxproDbfImport';
import { scanPhysicalLR } from '../lib/ocrEngine';
import {
  GST_STATE_CODE_OPTIONS,
  inferGstStateCodeAndName,
  validateIndianGstin,
  validateSafeUploadFile,
} from '../lib/gstinValidator';
import { GstinInputField } from './GstinInputField';
import {
  addDropdownItem,
  ALL_INDIA_BRANCH_OPTIONS,
  COMMON_REMARK_PRESETS,
  DEFAULT_PACKAGE_MODES,
  deleteDropdownItem,
  DELIVERY_MODE_CODES,
  editDropdownItem,
  getEffectiveCreditDayPresets,
  getEffectiveDistrictsForState,
  getEffectiveDropdownList,
  GST_PAID_BY_CODES,
  RISK_TYPE_CODES,
  upsertDistrictItem,
} from '../lib/dropdownMasterStore';
import {
  logBranchActivity,
  removeDocument,
  reserveNextSerialNumber,
  upsertDocument,
} from '../lib/firestoreStore';
import {
  GeneratedPdfResult,
  downloadPdfDirect,
  generateLR3CopyPDF,
  printPdfDirect,
} from '../lib/pdfEngine';
import { useDebouncedValue } from '../hooks/useDebounce';
import { PaginatedDataTable, TableColumn } from './PaginatedDataTable';
import { EditableSearchSelect, YesNoSelect } from './EditableSearchSelect';
import { SearchableSelect } from './SearchableSelect';
import { FoxProBiltyFormBody } from './FoxProBiltyFormBody';
import {
  downloadNicPartBJson,
  getEwayBillExpiryState,
  ParsedQrPayload,
  resolveEffectiveEwbValidUpto,
} from '../lib/ewayBillUtils';
import {
  extractDriverAutoFillDetails,
  extractPartyAutoFillDetails,
  filterBillingCustomerParties,
  filterConsigneeParties,
  filterConsignorParties,
  filterStrictBrokers,
  filterStrictDrivers,
  filterStrictTruckOwners,
} from '../lib/partySeparation';
import { CameraPodQrScannerModal } from './CameraPodQrScannerModal';
import { dataUrlToFile, openCameraStreamWithFallback, stopMediaStream } from '../lib/cameraHelper';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';
import { sharePdfDirect } from '../lib/shareUtils';
import { SupportedCountry } from '../lib/postalPinLookup';
import { VoiceDraftFields } from '../lib/voicePilot';
import { PinCountryInputs, useAutoPinLookup } from './CityPinCountryAutoFill';
import {
  EntityQuickPreviewCard,
  formatDriverDetailsLine,
  formatPartyDetailsLine,
  formatVehicleDetailsLine,
  RichEntityPicker,
} from './RichEntityPicker';
import { deleteIdbObject, loadIdbObject, saveIdbObject } from '../lib/indexedDbStore';
import { ExpiryAlertBadge } from './ExpiryAlertBadge';
import {
  computeKantaTotals,
  MultiDriverRepeater,
  MultiEwbRepeater,
  MultiInvoiceRepeater,
  MultiKantaRepeater,
  MultiNoYesToggle,
  MultiVehicleRepeater,
} from './MultiFieldToggles';
import { recallCnWithIdbFallback } from '../lib/foxproRecall';
import { dedupeAndSortConsignments, normalizeDocNoKey } from '../lib/dedupeAndSort';
import { computeSmartPendingAlerts } from '../lib/pendingAlertsEngine';
import {
  BiltyDraftTabSnapshot,
  BiltyUnsavedTab,
  loadIsolatedBiltyDraftTabs,
  MAX_UNSAVED_CN_TABS,
  saveIsolatedBiltyDraftTabs,
} from '../lib/foxproRelationalEngine';
import { MultiRoleEntitySelector } from './MultiRoleEntitySelector';
import {
  FoxProBiltyTabsBar,
  FoxProF2BiltySearchModal,
  FoxProMultiRowGridModal,
} from './FoxProBiltyTabsAndF2Modal';
import { OrientationToggle } from './OrientationToggle';
import { PrintOrientation } from '../lib/printOrientation';

const DEFAULT_CN_ADV_ROW = (): LorryAdvanceRow => ({
  payeeType: 'Driver',
  accountName: '',
  holderName: '',
  bankName: '',
  bankAccountNo: '',
  bankIfsc: '',
  upiId: '',
  refNo: '',
  advanceDate: todayISO(),
  mode: 'NEFT',
  amount: 0,
});

interface ConsignmentModuleProps {
  ownerUid: string;
  activeStaffCode: string;
  activeStaffName: string;
  activeBranchCode: string;
  activeFy: string;
  isMasterAdmin: boolean;
  readOnly?: boolean;
  consignments: ConsignmentNote[];
  lorryHires?: LorryHire[];
  invoices?: Invoice[];
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  company: CompanySettings;
  onPreviewPdf: (pdf: GeneratedPdfResult, folder: DriveFolderName) => void;
  onAutoUploadPdfToDrive?: (pdf: GeneratedPdfResult, category: 'LR_Copy', subFolder?: string) => Promise<void>;
  onSendCnToInvoice: (cn: ConsignmentNote) => void;
  onSwitchFy: (fy: string) => void;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

const ConsignmentModuleInner: React.FC<ConsignmentModuleProps> = ({
  ownerUid,
  activeStaffCode,
  activeStaffName,
  activeBranchCode,
  activeFy,
  isMasterAdmin,
  readOnly = false,
  consignments,
  lorryHires = [],
  invoices = [],
  parties,
  vehicles,
  drivers,
  company,
  onPreviewPdf,
  onAutoUploadPdfToDrive,
  onSendCnToInvoice,
  onSwitchFy,
  onShowConfirm,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const totalFreightInputRef = useRef<HTMLInputElement | null>(null);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const [liveCameraOpen, setLiveCameraOpen] = useState(false);
  const [usbStatus, setUsbStatus] = useState<string | null>(null);
  const fyShort = getFyShortCode(activeFy);
  const branchPrefix =
    activeBranchCode && activeBranchCode !== 'ALL' ? activeBranchCode.slice(0, 3) : 'KOL';

  const isMobileDevice = useMemo(
    () =>
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''),
    []
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBilled, setEditingBilled] = useState(false);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string>('');
  const [editingBilledTaxInvNo, setEditingBilledTaxInvNo] = useState<string>('');
  const [lrOrientation, setLrOrientation] = useState<PrintOrientation>('l');
  const [division, setDivision] = useState<'FTL' | 'LOGISTICS'>('FTL');
  const [billedAtBranch, setBilledAtBranch] = useState<string>(() => {
    if (activeBranchCode && activeBranchCode !== 'ALL') {
      const matched = (company.branches || []).find((b) => b.branchCode === activeBranchCode);
      if (matched) return matched.branchName;
    }
    return 'Kolkata';
  });
  const [dbfSerialStats, setDbfSerialStats] = useState<DbfLatestSerialSummary | null>(null);
  const cnNoDirtyRef = useRef(false);
  const savedRegisterRef = useRef<HTMLDivElement | null>(null);
  const [directCnSearch, setDirectCnSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    void loadRawDbfArchiveFromIdb()
      .then((tables) => {
        if (!cancelled && tables && tables.length > 0) {
          setDbfSerialStats(extractHighestBillAndCnFromRawDbf(tables));
        }
      })
      .catch(() => {
        // Ignore raw archive read errors
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const nextSequentialCnNo = useMemo(() => {
    const activeFyNorm = isAllFinancialYears(activeFy)
      ? resolveSaveFinancialYear(activeFy)
      : normalizeFyLabel(activeFy);
    const serialFyShort = getFyShortCode(activeFyNorm);
    const prefix = (company.serialConfig?.ftlCnPrefix || branchPrefix || 'KOL').trim().toUpperCase();
    const startNo = Number(company.serialConfig?.ftlCnStart || 147);
    let maxNum = 0;
    consignments.forEach((c) => {
      if (!matchesSelectedFinancialYear(c.financialYear, c.cnDate, activeFyNorm)) return;
      const n = extractTrailingSerialNumber(c.cnNo);
      if (n > maxNum && n < 1000000) {
        maxNum = n;
      }
    });
    if (dbfSerialStats?.maxCnNum && dbfSerialStats.maxCnNum > maxNum && dbfSerialStats.maxCnNum < 1000000) {
      maxNum = dbfSerialStats.maxCnNum;
    }
    const nextNum = Math.max(startNo, maxNum > 0 ? maxNum + 1 : startNo);
    return `${prefix}-${nextNum}/${serialFyShort}`;
  }, [consignments, activeFy, company.serialConfig, branchPrefix, dbfSerialStats]);

  const [autoAtomicCn, setAutoAtomicCn] = useState(true);
  const [cnNo, setCnNo] = useState(() => nextSequentialCnNo);
  const [cnDate, setCnDate] = useState(todayISO());
  const [deliveryOffice, setDeliveryOffice] = useState('');
  const [deliveryType, setDeliveryType] = useState<'Door Delivery' | 'Port Delivery' | 'Party Delivery' | 'Godown Delivery'>('Party Delivery');
  const [freightMode, setFreightMode] = useState<'To Pay' | 'Paid' | 'To Be Billed'>('To Pay');
  const [originGstStateCode, setOriginGstStateCode] = useState('19');
  const [destGstStateCode, setDestGstStateCode] = useState('');
  const [stockTransfer, setStockTransfer] = useState(false);

  // Mandatory Billing Party & Credit Days Lock
  const [billingPartyName, setBillingPartyName] = useState('');
  const [selectedBillingPartyId, setSelectedBillingPartyId] = useState('');
  const [creditDaysOption, setCreditDaysOption] = useState<string>('');
  const [customCreditDays, setCustomCreditDays] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [shareStatusMsg, setShareStatusMsg] = useState<string | null>(null);

  const [consignorName, setConsignorName] = useState('');
  const [selectedConsignorId, setSelectedConsignorId] = useState('');
  const [consignorAddress, setConsignorAddress] = useState('');
  const [consignorPinCode, setConsignorPinCode] = useState('');
  const [consignorCountry, setConsignorCountry] = useState<SupportedCountry>('India');
  const [consignorGstin, setConsignorGstin] = useState('');
  const [consigneeName, setConsigneeName] = useState('');
  const [selectedConsigneeId, setSelectedConsigneeId] = useState('');
  const [consigneeAddress, setConsigneeAddress] = useState('');
  const [consigneePinCode, setConsigneePinCode] = useState('');
  const [consigneeCountry, setConsigneeCountry] = useState<SupportedCountry>('India');
  const [consigneeGstin, setConsigneeGstin] = useState('');
  const [packages, setPackages] = useState('');
  const [packageMode, setPackageMode] = useState('NOS');
  const [particulars, setParticulars] = useState('');
  const [multiGoodsItems, setMultiGoodsItems] = useState<MultiGoodsItem[]>([]);
  const [hasMultiWeight, setHasMultiWeight] = useState(false);
  const [multiWeights, setMultiWeights] = useState<MultiWeightRow[]>([]);
  const [rateMode, setRateMode] = useState('Fixed Lorry Freight (Lump Sum)');
  const [ratePerUnit, setRatePerUnit] = useState('');
  const [nettWeight, setNettWeight] = useState('0');
  const [grossWeight, setGrossWeight] = useState('0');
  const [chargedWeight, setChargedWeight] = useState('0');
  const [loadingCharge, setLoadingCharge] = useState('0');
  const [unloadingCharge, setUnloadingCharge] = useState('0');
  const [returnLorryCharge, setReturnLorryCharge] = useState('0');
  const [sttCharge, setSttCharge] = useState('0');
  const [otherCharge, setOtherCharge] = useState('0');
  const [totalFreight, setTotalFreight] = useState('0');
  const [highlightFreightWarning, setHighlightFreightWarning] = useState(false);
  const [paidAmount, setPaidAmount] = useState('0');
  const [toPayAmount, setToPayAmount] = useState('0');

  // Yes/No Toggles for Vehicle Input, Tax Invoice, Multi E-Way Bill, Multi Vehicle & Insurance
  const [hasVehicleNo, setHasVehicleNo] = useState(true);
  const [hasTaxInvoice, setHasTaxInvoice] = useState(true);
  const [hasMultiTaxInv, setHasMultiTaxInv] = useState(false);
  const [hasMultiEwayBill, setHasMultiEwayBill] = useState(false);
  const [hasMultiVehicle, setHasMultiVehicle] = useState(false);

  const [taxInvNo, setTaxInvNo] = useState('');
  const [taxInvDate, setTaxInvDate] = useState('');
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [ewayBillDate, setEwayBillDate] = useState('');
  const [ewayBillValidUpto, setEwayBillValidUpto] = useState('');
  const [ewbExtensions, setEwbExtensions] = useState<EwbExtensionLog[]>([]);
  const [ewayPlace, setEwayPlace] = useState('');
  const [ewayPinCode, setEwayPinCode] = useState('');
  const [ewbQrModalOpen, setEwbQrModalOpen] = useState(false);
  const [lrBarcodeModalOpen, setLrBarcodeModalOpen] = useState(false);
  const [ewbTrackerMsg, setEwbTrackerMsg] = useState<string | null>(null);
  const [extraTaxInvoices, setExtraTaxInvoices] = useState<ExtraTaxInvoice[]>([]);
  const [extraEwayBills, setExtraEwayBills] = useState<ExtraEwayBill[]>([]);
  const [extraVehicles, setExtraVehicles] = useState<string[]>([]);
  const [multiVehicleRows, setMultiVehicleRows] = useState<MultiVehicleDetailRow[]>([]);
  const [valueOfGoods, setValueOfGoods] = useState('0');
  const [truckNo, setTruckNo] = useState('');
  const [selectedVehicleId, setSelectedVehicleId] = useState('');

  // All-India Geo Cascade (State with GST code -> District -> Place/City)
  const [fromState, setFromState] = useState('19 - West Bengal');
  const [fromDistrict, setFromDistrict] = useState('Kolkata');
  const [fromCity, setFromCity] = useState('KOLKATA');
  const [fromPinCode, setFromPinCode] = useState('700001');
  const [fromCountry, setFromCountry] = useState<SupportedCountry>('India');
  const [toState, setToState] = useState('');
  const [toDistrict, setToDistrict] = useState('');
  const [toCity, setToCity] = useState('');
  const [toPinCode, setToPinCode] = useState('');
  const [toCountry, setToCountry] = useState<SupportedCountry>('India');

  useAutoPinLookup(consignorAddress, consignorPinCode, consignorCountry, (pin, country) => {
    setConsignorPinCode(pin);
    setConsignorCountry(country);
  });
  useAutoPinLookup(consigneeAddress, consigneePinCode, consigneeCountry, (pin, country) => {
    setConsigneePinCode(pin);
    setConsigneeCountry(country);
  });
  useAutoPinLookup(fromCity, fromPinCode, fromCountry, (pin, country) => {
    setFromPinCode(pin);
    setFromCountry(country);
  });
  useAutoPinLookup(toCity, toPinCode, toCountry, (pin, country) => {
    setToPinCode(pin);
    setToCountry(country);
    if (!ewayPlace.trim()) setEwayPinCode(pin);
  });
  useAutoPinLookup(ewayPlace, ewayPinCode, toCountry, (pin) => {
    setEwayPinCode(pin);
  });

  useEffect(() => {
    const onVoiceDraft = (evt: Event) => {
      const detail = (evt as CustomEvent<VoiceDraftFields>).detail;
      if (!detail) return;
      if (detail.consignorName) setConsignorName(detail.consignorName);
      if (detail.consigneeName) setConsigneeName(detail.consigneeName);
      if (detail.partyName && !detail.consignorName) setBillingPartyName(detail.partyName);
      if (detail.fromCity) setFromCity(detail.fromCity);
      if (detail.toCity) setToCity(detail.toCity);
      if (detail.truckNo) {
        setHasVehicleNo(true);
        setTruckNo(detail.truckNo);
      }
      if (detail.ewayBillNo) setEwayBillNo(detail.ewayBillNo);
      if (detail.freight) setTotalFreight(detail.freight);
      if (detail.goodsDesc) setParticulars(detail.goodsDesc);
    };
    window.addEventListener('drc:voice-draft-fill', onVoiceDraft);
    return () => window.removeEventListener('drc:voice-draft-fill', onVoiceDraft);
  }, []);

  const [engineNo, setEngineNo] = useState('');
  const [chassisNo, setChassisNo] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [selectedOwnerId, setSelectedOwnerId] = useState('');
  const [ownerMode, setOwnerMode] = useState<'S' | 'M'>('S');
  const [additionalOwners, setAdditionalOwners] = useState<MultiRoleEntityRow[]>([]);
  const [ownerTdsPct, setOwnerTdsPct] = useState(0);
  const [brokerName, setBrokerName] = useState('');
  const [selectedBrokerId, setSelectedBrokerId] = useState('');
  const [brokerMode, setBrokerMode] = useState<'S' | 'M'>('S');
  const [additionalBrokers, setAdditionalBrokers] = useState<MultiRoleEntityRow[]>([]);
  const [brokerTdsPct, setBrokerTdsPct] = useState(0);
  const [driverName, setDriverName] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState('');
  const [driverMode, setDriverMode] = useState<'S' | 'M'>('S');
  const [driverTdsPct, setDriverTdsPct] = useState(0);
  const [driverDlNo, setDriverDlNo] = useState('');
  const [driverDlExpiry, setDriverDlExpiry] = useState('');
  const [driverMobile, setDriverMobile] = useState('');
  const [driverAadhaarNo, setDriverAadhaarNo] = useState('');
  const [hasMultiDriver, setHasMultiDriver] = useState(false);
  const [extraDrivers, setExtraDrivers] = useState<MultiDriverRow[]>([]);
  const [draftTabs, setDraftTabs] = useState<BiltyUnsavedTab[]>([]);
  const [activeDraftTabId, setActiveDraftTabId] = useState<string | null>(null);
  const [f2SearchOpen, setF2SearchOpen] = useState(false);
  const [multiRowGridOpen, setMultiRowGridOpen] = useState(false);
  const draftTabsReadyRef = useRef(false);

  // Kanta / Weighbridge Slip (Primary + Multi-Kanta)
  const [hasMultiKanta, setHasMultiKanta] = useState(false);
  const [kantaSlipNo, setKantaSlipNo] = useState('');
  const [kantaLoadedWt, setKantaLoadedWt] = useState('');
  const [kantaUnloadedWt, setKantaUnloadedWt] = useState('');
  const [kantaSlips, setKantaSlips] = useState<KantaSlipRow[]>([]);

  // Linked Lorry Hire Advance Repeater (Driver / Owner / Broker + UPI/UTR Ref)
  const [editingHireId, setEditingHireId] = useState<string | null>(null);
  const [cnHireGross, setCnHireGross] = useState('');
  const [hasMultiAdvance, setHasMultiAdvance] = useState(false);
  const [hireAdvances, setHireAdvances] = useState<LorryAdvanceRow[]>([DEFAULT_CN_ADV_ROW()]);

  // Short Codes & Insurance
  const [deliveryModeCode, setDeliveryModeCode] = useState<'P' | 'G' | 'D'>('P');
  const [gstPaidByCode, setGstPaidByCode] = useState<'R' | 'E' | 'T'>('E');
  const [gstPaidBy, setGstPaidBy] = useState('Consignee');
  const [riskTakenBy, setRiskTakenBy] = useState<'O' | 'C' | 'I'>('O');
  const [billToPartyFlag, setBillToPartyFlag] = useState(false);
  const [insurancePolicyNo, setInsurancePolicyNo] = useState('');
  const [insurancePolicyDate, setInsurancePolicyDate] = useState('');
  const [insuranceAmount, setInsuranceAmount] = useState('0');
  const [hasMultiInsurance, setHasMultiInsurance] = useState(false);
  const [extraInsurances, setExtraInsurances] = useState<ExtraInsuranceItem[]>([]);
  const [insuranceStatus, setInsuranceStatus] = useState('The Customer has not insured the consignment');
  const [remarks, setRemarks] = useState('');
  const [scannedLrDataUrl, setScannedLrDataUrl] = useState('');

  // FoxPro Exact Dual-Photo Bilty Fields + Multi-Select Selections
  const [refCnNo, setRefCnNo] = useState('');
  const [transportMode, setTransportMode] = useState<'Road' | 'Rail' | 'Air' | string>('Road');
  const [bookingBasis, setBookingBasis] = useState<'Party' | 'Franchise' | 'Cash' | string>('Party');
  const [originGstNo, setOriginGstNo] = useState('');
  const [primaryHsn, setPrimaryHsn] = useState('');
  const [billingGstNo, setBillingGstNo] = useState('');
  const [deliverAt, setDeliverAt] = useState('');
  const [consignorHsn, setConsignorHsn] = useState('');
  const [consigneeHsn, setConsigneeHsn] = useState('');
  const [pkgDetails, setPkgDetails] = useState('');
  const [isChallanAttached, setIsChallanAttached] = useState(true);
  const [insuranceCo, setInsuranceCo] = useState('');
  const [billAdjustmentDetails, setBillAdjustmentDetails] = useState('');
  const [addlDetailsEnabled, setAddlDetailsEnabled] = useState(false);
  const [bSaveCnYn, setBSaveCnYn] = useState<'Y' | 'N'>('Y');
  const [printPdfYn, setPrintPdfYn] = useState<'Y' | 'N'>('N');
  const [bMultiSelections, setBMultiSelections] = useState<Record<string, string[]>>({});
  const setBMulti = useCallback((key: string, vals: string[]) => {
    setBMultiSelections((prev) => ({ ...prev, [key]: vals }));
  }, []);

  // Lorry Hire Details (Photo 2 Middle Band)
  const [lhChallanDate, setLhChallanDate] = useState('');
  const [lhChallanNo, setLhChallanNo] = useState('');
  const [lhDetnFrom, setLhDetnFrom] = useState('');
  const [lhDetnTo, setLhDetnTo] = useState('');
  const [lhDetnDays, setLhDetnDays] = useState('0');
  const [lhDetnPerDay, setLhDetnPerDay] = useState('0');
  const [lhDetnTotal, setLhDetnTotal] = useState('0');
  const [lhWeight, setLhWeight] = useState('0.000');
  const [lhRate, setLhRate] = useState('0');
  const [lhLoading, setLhLoading] = useState('0');
  const [lhUnloadingDate, setLhUnloadingDate] = useState('');
  const [lhUnloadingAmt, setLhUnloadingAmt] = useState('0');
  const [lhKantaParking, setLhKantaParking] = useState('0');
  const [lhShortage, setLhShortage] = useState('0');
  const [lhDetention, setLhDetention] = useState('0');
  const [lhRctChlnDt, setLhRctChlnDt] = useState('');
  const [lhTds, setLhTds] = useState('0');
  const [lhBalancePaid, setLhBalancePaid] = useState('0');
  const [lhExtraAdvance, setLhExtraAdvance] = useState('0');
  const [lhExtraAdvanceDate, setLhExtraAdvanceDate] = useState('');
  const [lhRateMode, setLhRateMode] = useState('WEIGHT');
  const [lhDescr, setLhDescr] = useState('');
  const [lhTotExtra, setLhTotExtra] = useState('0');
  const [lhRemarks, setLhRemarks] = useState('');

  // Staff Details (Photo 2 Staff Band)
  const [staffRupees, setStaffRupees] = useState('0');
  const [staffChallanAmt, setStaffChallanAmt] = useState('0');
  const [staffTravelling, setStaffTravelling] = useState('');
  const [staffMisc, setStaffMisc] = useState('');
  const [staffWheels, setStaffWheels] = useState('');
  const [staffNameField, setStaffNameField] = useState('');
  const [staffAdvAmt, setStaffAdvAmt] = useState('0');
  const [staffAdvDate, setStaffAdvDate] = useState('');
  const [staffPaidAmt, setStaffPaidAmt] = useState('0');
  const [staffPaidDate, setStaffPaidDate] = useState('');
  const [staffBalAmt, setStaffBalAmt] = useState('0');
  const [staffBalDate, setStaffBalDate] = useState('');

  // Bill Details (Party) + Pay 1..12 Cheque Strip (Photo 2 Bottom Band)
  const [bpInsrChrgs, setBpInsrChrgs] = useState('0');
  const [bpCollChrgs, setBpCollChrgs] = useState('0');
  const [bpSurcharge, setBpSurcharge] = useState('0');
  const [bpDetention, setBpDetention] = useState('0');
  const [bpFumigation, setBpFumigation] = useState('0');
  const [bpAdvanceAmt, setBpAdvanceAmt] = useState('0');
  const [bpChequeDate, setBpChequeDate] = useState('');
  const [bpChequeNo, setBpChequeNo] = useState('');
  const [bpAdvExAmt, setBpAdvExAmt] = useState('0.00');
  const [bpAdvExDate, setBpAdvExDate] = useState('');
  const [bpTdsAmt, setBpTdsAmt] = useState('0.00');
  const [bpPaySlots, setBpPaySlots] = useState<Array<{ amount: string; date: string; chequeNo: string }>>(() =>
    Array.from({ length: 12 }, () => ({ amount: '0.00', date: '', chequeNo: '' }))
  );

  const [ocrStatus, setOcrStatus] = useState<string | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrMissingFields, setOcrMissingFields] = useState<string[]>([]);
  const [ocrFyMismatch, setOcrFyMismatch] = useState<{
    detectedFy: string;
    detectedDate: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [pendingFilter, setPendingFilter] = useState<'all' | 'pendingChallan' | 'pendingPod' | 'pendingBilling'>('all');
  const debouncedSearch = useDebouncedValue(search, 200);
  const lrDraftHydratedRef = useRef(false);
  const FTL_LR_DRAFT_KEY = 'drc_draft_lr_ftl_v1';

  // Live Dropdown Master Lists (Firestore synced)
  const branchDropdownOptions = useMemo(() => {
    const companyBranches = (company.branches || []).map((b) => b.branchName).filter(Boolean);
    return Array.from(new Set([...ALL_INDIA_BRANCH_OPTIONS, ...companyBranches])).sort((a, b) =>
      a.localeCompare(b)
    );
  }, [company.branches]);
  const goodsOptions = useMemo(() => {
    const base = getEffectiveDropdownList(company, 'goodsTypes');
    return base.includes('MULTI') ? base : [...base, 'MULTI'];
  }, [company]);
  const packageModeOptions = useMemo(() => {
    const base = getEffectiveDropdownList(company, 'packageModes');
    const merged = Array.from(new Set([...DEFAULT_PACKAGE_MODES, ...base]));
    return merged;
  }, [company]);
  const rateModeOptions = useMemo(() => getEffectiveDropdownList(company, 'rateModes'), [company]);
  const paymentModeOptions = useMemo(() => getEffectiveDropdownList(company, 'paymentModes'), [company]);
  const deliveryPlaceOptions = useMemo(() => getEffectiveDropdownList(company, 'deliveryPlaces'), [company]);
  const stateOptions = useMemo(() => getEffectiveDropdownList(company, 'states'), [company]);
  const fromDistrictOptions = useMemo(
    () => getEffectiveDistrictsForState(company, fromState),
    [company, fromState]
  );
  const toDistrictOptions = useMemo(
    () => getEffectiveDistrictsForState(company, toState),
    [company, toState]
  );
  const creditDayPresets = useMemo(() => getEffectiveCreditDayPresets(company), [company]);
  const billingCustomerParties = useMemo(
    () => filterBillingCustomerParties({ parties, drivers, consignments }),
    [parties, drivers, consignments]
  );
  const consignorParties = useMemo(() => filterConsignorParties(parties), [parties]);
  const consigneeParties = useMemo(() => filterConsigneeParties(parties), [parties]);
  const brokerMasterParties = useMemo(
    () =>
      filterStrictBrokers([...parties]).sort((a, b) => a.name.localeCompare(b.name)),
    [parties]
  );
  const ownerAndBrokerParties = useMemo(
    () =>
      filterStrictTruckOwners([...parties]).sort((a, b) => a.name.localeCompare(b.name)),
    [parties]
  );
  const strictDrivers = useMemo(
    () => filterStrictDrivers(drivers, parties),
    [drivers, parties]
  );

  const lastSavedCnNo = useMemo(() => {
    if (consignments.length > 0) {
      const sorted = dedupeAndSortConsignments(consignments, 'desc');
      return sorted[0]?.cnNo || '';
    }
    return dbfSerialStats?.maxCnNum ? String(dbfSerialStats.maxCnNum) : '';
  }, [consignments, dbfSerialStats]);

  const historicalOptions = useMemo(() => {
    const uniq = (arr: Array<string | undefined | null>) =>
      Array.from(new Set(arr.map((x) => String(x || '').trim()).filter(Boolean)));
    return {
      refCns: uniq(consignments.map((c) => c.refCnNo)),
      cities: uniq([
        ...deliveryPlaceOptions,
        ...consignments.flatMap((c) => [c.fromCity, c.toCity, c.deliverAt, c.deliveryOffice]),
      ]),
      gsts: uniq([
        ...parties.map((p) => p.gstin),
        ...consignments.flatMap((c) => [c.consignorGstin, c.consigneeGstin]),
      ]),
      hsns: uniq([
        '996511',
        '996519',
        '996791',
        ...consignments.flatMap((c) => [c.consignorHsn, c.consigneeHsn]),
      ]),
      ewbs: uniq(consignments.map((c) => c.ewayBillNo)),
      invoices: uniq(consignments.map((c) => c.taxInvNo)),
      pkgDetails: uniq(['AS PER CHALLAN', 'LOOSE', 'BOXES', 'BAGS', 'DRUMS', 'BUNDLES', 'PALLETS']),
      insCos: uniq([
        'NEW INDIA ASSURANCE',
        'ORIENTAL INSURANCE',
        'UNITED INDIA INSURANCE',
        'NATIONAL INSURANCE',
        'ICICI LOMBARD',
        'HDFC ERGO',
        'TATA AIG',
        ...consignments.map((c) => c.insuranceCo),
      ]),
      billAdj: uniq(consignments.map((c) => c.billAdjustmentDetails)),
      challans: uniq([
        ...lorryHires.map((l) => l.cnNo),
        ...consignments.map((c) => {
          const ed = (c.extra_data || {}) as Record<string, unknown>;
          const lh = (ed.lorryHireDetails || {}) as Record<string, unknown>;
          return String(lh.challanNo || '');
        }),
      ]),
      staffNames: uniq([
        activeStaffName,
        'SUNIL',
        ...consignments.map((c) => {
          const ed = (c.extra_data || {}) as Record<string, unknown>;
          const st = (ed.staffDetails || {}) as Record<string, unknown>;
          return String(st.staffName || '');
        }),
      ]),
      wheels: uniq(['6', '10', '12', '14', '16', '18', '22']),
    };
  }, [consignments, parties, lorryHires, deliveryPlaceOptions, activeStaffName]);

  const resolvedCreditDays = useMemo(() => {
    if (!creditDaysOption) return 0;
    if (creditDaysOption === 'custom') {
      const n = Math.round(Number(customCreditDays));
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    const n = Math.round(Number(creditDaysOption));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [creditDaysOption, customCreditDays]);

  useEffect(() => {
    if (!editingId && !cnNoDirtyRef.current) {
      setCnNo(nextSequentialCnNo);
    }
  }, [editingId, nextSequentialCnNo]);

  useEffect(() => {
    let cancelled = false;
    void loadIdbObject<Record<string, unknown>>(FTL_LR_DRAFT_KEY).then((draft) => {
      lrDraftHydratedRef.current = true;
      if (cancelled || !draft || editingId) return;
      if (typeof draft.cnNo === 'string' && draft.cnNo.trim()) {
        setCnNo(draft.cnNo);
        cnNoDirtyRef.current = true;
      }
      if (typeof draft.cnDate === 'string' && draft.cnDate) setCnDate(draft.cnDate);
      if (typeof draft.billedAtBranch === 'string' && draft.billedAtBranch) setBilledAtBranch(draft.billedAtBranch);
      if (typeof draft.billingPartyName === 'string') setBillingPartyName(draft.billingPartyName);
      if (typeof draft.creditDaysOption === 'string') setCreditDaysOption(draft.creditDaysOption);
      if (typeof draft.consignorName === 'string') setConsignorName(draft.consignorName);
      if (typeof draft.consignorAddress === 'string') setConsignorAddress(draft.consignorAddress);
      if (typeof draft.consignorGstin === 'string') setConsignorGstin(draft.consignorGstin);
      if (typeof draft.consigneeName === 'string') setConsigneeName(draft.consigneeName);
      if (typeof draft.consigneeAddress === 'string') setConsigneeAddress(draft.consigneeAddress);
      if (typeof draft.consigneeGstin === 'string') setConsigneeGstin(draft.consigneeGstin);
      if (typeof draft.truckNo === 'string') setTruckNo(draft.truckNo);
      if (typeof draft.fromCity === 'string' && draft.fromCity) setFromCity(draft.fromCity);
      if (typeof draft.toCity === 'string') setToCity(draft.toCity);
      if (typeof draft.packages === 'string') setPackages(draft.packages);
      if (typeof draft.particulars === 'string') setParticulars(draft.particulars);
      if (typeof draft.nettWeight === 'string') setNettWeight(draft.nettWeight);
      if (typeof draft.rateMode === 'string') setRateMode(draft.rateMode);
      if (typeof draft.ratePerUnit === 'string') setRatePerUnit(draft.ratePerUnit);
      if (typeof draft.totalFreight === 'string') setTotalFreight(draft.totalFreight);
      if (typeof draft.ewayBillNo === 'string') setEwayBillNo(draft.ewayBillNo);
      if (typeof draft.driverName === 'string') setDriverName(draft.driverName);
      if (typeof draft.driverMobile === 'string') setDriverMobile(draft.driverMobile);
      if (typeof draft.remarks === 'string') setRemarks(draft.remarks);
      if (draft.billingPartyName || draft.consignorName || draft.toCity || draft.truckNo) {
        setOcrStatus('Restored unsaved LR / Consignment draft cleanly after refresh.');
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!lrDraftHydratedRef.current || editingId) return;
    const hasInput = Boolean(
      billingPartyName.trim() ||
        consignorName.trim() ||
        consigneeName.trim() ||
        toCity.trim() ||
        truckNo.trim() ||
        ewayBillNo.trim() ||
        Number(totalFreight || 0) > 0
    );
    if (!hasInput) return;
    const timer = window.setTimeout(() => {
      void saveIdbObject(FTL_LR_DRAFT_KEY, {
        cnNo,
        cnDate,
        billedAtBranch,
        billingPartyName,
        creditDaysOption,
        consignorName,
        consignorAddress,
        consignorGstin,
        consigneeName,
        consigneeAddress,
        consigneeGstin,
        truckNo,
        fromCity,
        toCity,
        packages,
        particulars,
        nettWeight,
        rateMode,
        ratePerUnit,
        totalFreight,
        ewayBillNo,
        driverName,
        driverMobile,
        remarks,
        savedAt: Date.now(),
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    editingId,
    cnNo,
    cnDate,
    billedAtBranch,
    billingPartyName,
    creditDaysOption,
    consignorName,
    consignorAddress,
    consignorGstin,
    consigneeName,
    consigneeAddress,
    consigneeGstin,
    truckNo,
    fromCity,
    toCity,
    packages,
    particulars,
    nettWeight,
    rateMode,
    ratePerUnit,
    totalFreight,
    ewayBillNo,
    driverName,
    driverMobile,
    remarks,
  ]);

  const indexedCNs = useMemo(() => {
    const sorted = dedupeAndSortConsignments(consignments, 'asc');
    return sorted.map((c) => ({
      item: c,
      haystack: `${c.cnNo || ''} ${c.consignorName || ''} ${c.consigneeName || ''} ${c.truckNo || ''} ${c.toCity || ''} ${c.branchCode || ''} ${c.taxInvNo || ''} ${c.ewayBillNo || ''} ${c.remarks || ''} ${(c.extraVehicles || []).join(' ')}`.toLowerCase(),
    }));
  }, [consignments]);

  const pendingAlerts = useMemo(
    () =>
      computeSmartPendingAlerts({
        consignments,
        lorryHires,
        invoices,
      }),
    [consignments, lorryHires, invoices]
  );

  const pendingSets = useMemo(() => {
    const challanIds = new Set(pendingAlerts.pendingChallan.map((c) => c.id));
    const podCnKeys = new Set(
      pendingAlerts.pendingPod.map((p) => normalizeDocNoKey(p.cnNo)).filter(Boolean)
    );
    const billingIds = new Set(pendingAlerts.pendingBilling.map((b) => b.id));
    return { challanIds, podCnKeys, billingIds };
  }, [pendingAlerts]);

  const filteredCNs = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return indexedCNs
      .filter(({ item, haystack }) => {
        if (q && !haystack.includes(q)) return false;
        if (pendingFilter === 'pendingChallan') return pendingSets.challanIds.has(item.id);
        if (pendingFilter === 'pendingPod') {
          const k = normalizeDocNoKey(item.cnNo);
          return k ? pendingSets.podCnKeys.has(k) : false;
        }
        if (pendingFilter === 'pendingBilling') return pendingSets.billingIds.has(item.id);
        return true;
      })
      .map((x) => x.item);
  }, [indexedCNs, debouncedSearch, pendingFilter, pendingSets]);

  const handleOCRFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const uploadCheck = validateSafeUploadFile(file, 'image_only');
      if (!uploadCheck.valid) {
        playAlertBeep();
        setOcrError(uploadCheck.reason || 'Blocked unsupported file.');
        return;
      }
      setOcrError(null);
      setOcrFyMismatch(null);
      setOcrMissingFields([]);
      setHighlightFreightWarning(false);
      setOcrStatus('Auto-rotating & scanning document (OCR + AI Vision)...');
      try {
        const { result, compressedDataUrl } = await scanPhysicalLR(
          file,
          (msg) => setOcrStatus(msg),
          Boolean(company?.backgroundAiEnabled)
        );
        if (compressedDataUrl) {
          setScannedLrDataUrl(compressedDataUrl.slice(0, 350000));
        }
        if (result.cnNo) {
          setCnNo(result.cnNo);
          setAutoAtomicCn(false);
        }
        if (result.cnDate) {
          setCnDate(result.cnDate);
          const detectedFy = tryResolveFinancialYearFromDate(result.cnDate);
          if (detectedFy && !isAllFinancialYears(activeFy) && normalizeFyLabel(detectedFy) !== normalizeFyLabel(activeFy)) {
            setOcrFyMismatch({ detectedFy, detectedDate: result.cnDate });
          }
        }
        if (result.consignorName) setConsignorName(result.consignorName);
        if (result.consignorAddress) setConsignorAddress(result.consignorAddress);
        if (result.consignorGstin) setConsignorGstin(result.consignorGstin);
        if (result.consigneeName) setConsigneeName(result.consigneeName);
        if (result.consigneeAddress) setConsigneeAddress(result.consigneeAddress);
        if (result.consigneeGstin) setConsigneeGstin(result.consigneeGstin);
        if (result.packages) setPackages(result.packages);
        if (result.packageMode) setPackageMode(result.packageMode);
        if (result.particulars) setParticulars(result.particulars);
        if (result.goodsRemarks) setRemarks(result.goodsRemarks);
        if (result.nettWeight) setNettWeight(String(result.nettWeight));
        if (result.grossWeight) setGrossWeight(String(result.grossWeight));
        if (result.chargedWeight) setChargedWeight(String(result.chargedWeight));
        if (result.rateType) setRateMode(result.rateType);
        if (result.fixedOrWeightRate) setRatePerUnit(String(result.fixedOrWeightRate));
        if (result.gstPaidByCode) {
          setGstPaidByCode(result.gstPaidByCode);
          setGstPaidBy(
            result.gstPaidByCode === 'R'
              ? 'Consignor'
              : result.gstPaidByCode === 'T'
                ? 'Transporter'
                : 'Consignee'
          );
        }
        if (typeof result.stockTransfer === 'boolean') {
          setStockTransfer(result.stockTransfer);
        }
        if (result.totalFreight && Number(result.totalFreight) > 0) {
          setTotalFreight(String(result.totalFreight));
          setToPayAmount(String(result.totalFreight));
          setHighlightFreightWarning(false);
        } else if (result.highlightTotalFreight) {
          setHighlightFreightWarning(true);
          playAlertBeep();
          setTimeout(() => {
            totalFreightInputRef.current?.focus();
            totalFreightInputRef.current?.select();
          }, 120);
        }
        const extractedTruck = (result.vehicleNo || result.truckNo || '').trim().toUpperCase();
        if (extractedTruck) {
          setHasVehicleNo(true);
          handleSelectVehicle(extractedTruck);
        }
        if (result.fromCity) setFromCity(result.fromCity);
        if (result.toCity) setToCity(result.toCity);
        if (result.ewayBillNo) setEwayBillNo(result.ewayBillNo);
        if (result.ewayBillDate) setEwayBillDate(result.ewayBillDate);
        if (result.ewayBillValidUpto) setEwayBillValidUpto(result.ewayBillValidUpto);
        if (result.extraEwayBills && result.extraEwayBills.length > 0) {
          setHasMultiEwayBill(true);
          setExtraEwayBills(
            result.extraEwayBills.map((e) => ({
              no: e.no || '',
              date: e.date || result.ewayBillDate || todayISO(),
              ...(e.validUpto ? { validUpto: e.validUpto } : {}),
            }))
          );
        }
        if (result.taxInvNo) {
          setHasTaxInvoice(true);
          setTaxInvNo(result.taxInvNo);
        }
        if (result.taxInvDate) setTaxInvDate(result.taxInvDate);
        if (result.extraTaxInvoices && result.extraTaxInvoices.length > 0) {
          setHasTaxInvoice(true);
          setExtraTaxInvoices(
            result.extraTaxInvoices.map((inv) => ({
              no: inv.no || '',
              date: inv.date || result.taxInvDate || todayISO(),
              value: inv.amount || 0,
            }))
          );
        }
        if (result.valueOfGoods) setValueOfGoods(String(result.valueOfGoods));
        if (result.ownerName) setOwnerName(result.ownerName);
        if (result.driverName) setDriverName(result.driverName);
        if (result.driverDlNo) setDriverDlNo(result.driverDlNo);
        if (result.missingOrUnclearFields && result.missingOrUnclearFields.length > 0) {
          setOcrMissingFields(result.missingOrUnclearFields);
        }
        setOcrStatus(
          `${result.appliedRotationDeg ? `[Auto-rotated ${result.appliedRotationDeg}°] ` : ''}${
            result.isCrossBorder
              ? `Cross-Border (${result.destinationCountry}) Detected — `
              : ''
          }${
            result.confidenceNote ||
            'Scanned values auto-filled below — every field remains 100% editable before saving.'
          }`
        );
      } catch (err) {
        setOcrError(err instanceof Error ? err.message : 'Document scan failed');
        setOcrStatus(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeFy]
  );

  // Ctrl + V clipboard image paste support anywhere in the LR workspace
  useEffect(() => {
    if (readOnly) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blobFile = item.getAsFile();
          if (blobFile) {
            e.preventDefault();
            void handleOCRFile(blobFile);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleOCRFile, readOnly]);

  const stopLiveCamera = useCallback(() => {
    stopMediaStream(liveStreamRef.current);
    liveStreamRef.current = null;
    setLiveCameraOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      stopMediaStream(liveStreamRef.current);
      liveStreamRef.current = null;
    };
  }, []);

  const handleOpenLiveCamera = async () => {
    setOcrError(null);
    setUsbStatus(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      if (cameraInputRef.current) {
        cameraInputRef.current.click();
      } else {
        setOcrError('Live camera stream is not supported in this browser.');
      }
      return;
    }
    try {
      const { stream } = await openCameraStreamWithFallback();
      liveStreamRef.current = stream;
      setLiveCameraOpen(true);
      setTimeout(() => {
        if (liveVideoRef.current) {
          liveVideoRef.current.srcObject = stream;
          void liveVideoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      if (cameraInputRef.current) {
        cameraInputRef.current.click();
      } else {
        setOcrError('Camera permission denied or device busy. Use Upload / Ctrl+V.');
      }
    }
  };

  const handleCaptureLiveFrame = async () => {
    const video = liveVideoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92)
    );
    stopLiveCamera();
    if (blob) {
      const file = new File([blob], `drc-camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
      void handleOCRFile(file);
    }
  };

  const handleAutoUsbScannerProbe = async () => {
    setOcrError(null);
    setUsbStatus('Probing USB / local WIA scanner hardware...');
    try {
      const navWithUsb = navigator as Navigator & {
        usb?: {
          getDevices: () => Promise<Array<{ productName?: string; manufacturerName?: string }>>;
          requestDevice: (opts: { filters: Array<Record<string, unknown>> }) => Promise<{
            productName?: string;
            manufacturerName?: string;
          }>;
        };
      };
      if (navWithUsb.usb) {
        const paired = await navWithUsb.usb.getDevices();
        if (paired.length > 0) {
          const devName = paired[0].productName || paired[0].manufacturerName || 'USB Scanner/Printer';
          setUsbStatus(
            `Detected ${devName}. Triggering Windows/Local scan picker or press Ctrl+V after scanning.`
          );
          fileInputRef.current?.click();
          return;
        }
        try {
          const picked = await navWithUsb.usb.requestDevice({ filters: [] });
          const devName = picked.productName || picked.manufacturerName || 'USB Device';
          setUsbStatus(
            `Linked ${devName}! Select your scanned image or press Ctrl+V to auto-fill.`
          );
          fileInputRef.current?.click();
          return;
        } catch {
          // User cancelled WebUSB prompt; open Windows/WIA file scanner fallback cleanly
        }
      }
      setUsbStatus(
        'HP Ink Tank 315 / WIA Scanner Bridge Ready — select scanned slip or paste via Ctrl+V.'
      );
      fileInputRef.current?.click();
    } catch {
      setUsbStatus('Ready for USB Scanner / WIA file upload or Ctrl+V paste.');
      fileInputRef.current?.click();
    }
  };

  const handleOneTapScanClick = () => {
    if (isMobileDevice && cameraInputRef.current) {
      cameraInputRef.current.click();
    } else if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const applyRouteSmartAutoFill = useCallback(
    (partyCandidate: string, destinationCandidate: string) => {
      const cleanParty = partyCandidate.trim().toLowerCase();
      const cleanDest = destinationCandidate.trim().toLowerCase();
      if (!cleanParty && !cleanDest) return;

      const sortedCns = [...consignments].sort((a, b) =>
        (b.cnDate || '').localeCompare(a.cnDate || '')
      );
      const exactMatch = sortedCns.find(
        (c) =>
          cleanParty &&
          cleanDest &&
          (c.billingPartyName?.toLowerCase() === cleanParty ||
            c.consignorName?.toLowerCase() === cleanParty) &&
          c.toCity?.toLowerCase() === cleanDest
      );
      const partyMatch = sortedCns.find(
        (c) =>
          cleanParty &&
          (c.billingPartyName?.toLowerCase() === cleanParty ||
            c.consignorName?.toLowerCase() === cleanParty)
      );
      const destMatch = sortedCns.find((c) => cleanDest && c.toCity?.toLowerCase() === cleanDest);

      const best = exactMatch || partyMatch || destMatch;
      if (!best) return;

      if (!creditDaysOption && best.creditDays && best.creditDays > 0) {
        if (creditDayPresets.includes(best.creditDays)) {
          setCreditDaysOption(String(best.creditDays));
        } else {
          setCreditDaysOption('custom');
          setCustomCreditDays(String(best.creditDays));
        }
      }
      if (!deliveryOffice.trim() && best.deliveryOffice) {
        setDeliveryOffice(best.deliveryOffice);
      }
      if (!particulars.trim() && best.particulars) {
        setParticulars(best.particulars);
      }
      const currentFreightNum = Number(totalFreight || 0);
      if ((totalFreight === '' || currentFreightNum <= 0) && Number(best.totalFreight || 0) > 0) {
        setTotalFreight(String(best.totalFreight));
        if (best.rateMode) setRateMode(best.rateMode);
        if (best.ratePerUnit) setRatePerUnit(String(best.ratePerUnit));
      }
    },
    [consignments, creditDaysOption, creditDayPresets, deliveryOffice, particulars, totalFreight]
  );

  const handleSelectConsignorEntity = (found: Party) => {
    const info = extractPartyAutoFillDetails(found);
    setConsignorName(found.name);
    setSelectedConsignorId(found.id);
    setConsignorAddress(info.address);
    setConsignorGstin(info.gstin);
    setConsignorPinCode(info.pinCode);
    setConsignorCountry(
      info.country === 'Bangladesh' || info.country === 'Nepal' || info.country === 'Bhutan'
        ? info.country
        : 'India'
    );
    applyRouteSmartAutoFill(billingPartyName || found.name, toCity);
  };

  const handleSelectConsignor = (name: string) => {
    setConsignorName(name);
    const clean = name.trim().toLowerCase();
    const matches = consignorParties.filter((p) => p.name.trim().toLowerCase() === clean);
    if (matches.length === 1) {
      handleSelectConsignorEntity(matches[0]);
      return;
    }
    setSelectedConsignorId('');
    applyRouteSmartAutoFill(billingPartyName || name, toCity);
  };

  const handleSelectConsigneeEntity = (found: Party) => {
    const info = extractPartyAutoFillDetails(found);
    setConsigneeName(found.name);
    setSelectedConsigneeId(found.id);
    setConsigneeAddress(info.address);
    setConsigneeGstin(info.gstin);
    setConsigneePinCode(info.pinCode);
    setConsigneeCountry(
      info.country === 'Bangladesh' || info.country === 'Nepal' || info.country === 'Bhutan'
        ? info.country
        : 'India'
    );
  };

  const handleSelectConsignee = (name: string) => {
    setConsigneeName(name);
    const clean = name.trim().toLowerCase();
    const matches = consigneeParties.filter((p) => p.name.trim().toLowerCase() === clean);
    if (matches.length === 1) {
      handleSelectConsigneeEntity(matches[0]);
      return;
    }
    setSelectedConsigneeId('');
  };

  const handleSelectVehicleEntity = (found: Vehicle) => {
    const upper = found.truckNo.toUpperCase();
    setTruckNo(upper);
    setSelectedVehicleId(found.id);
    setEngineNo(found.engineNo || '');
    setChassisNo(found.chassisNo || '');
    setOwnerName(found.ownerName || '');
    const ownerMatches = ownerAndBrokerParties.filter(
      (p) => p.name.trim().toLowerCase() === (found.ownerName || '').trim().toLowerCase()
    );
    setSelectedOwnerId(ownerMatches.length === 1 ? ownerMatches[0].id : '');
    const lastTrip = [...consignments]
      .filter((c) => c.truckNo?.toUpperCase() === upper)
      .sort((a, b) => (b.cnDate || '').localeCompare(a.cnDate || ''))[0];
    if (lastTrip) {
      if (lastTrip.driverName) {
        const drvNameLower = (lastTrip.driverName || '').trim().toLowerCase();
        const drvMatch = strictDrivers.find(
          (d) => d.name.trim().toLowerCase() === drvNameLower
        );
        setDriverName(lastTrip.driverName);
        setDriverDlNo(lastTrip.driverDlNo || drvMatch?.dlNo || '');
        setDriverDlExpiry(lastTrip.driverDlExpiry || drvMatch?.dlExpiry || '');
        setDriverMobile(lastTrip.driverMobile || drvMatch?.phone || '');
        setDriverAadhaarNo(lastTrip.driverAadhaarNo || drvMatch?.aadhaarNo || '');
        setSelectedDriverId(drvMatch?.id || '');
      }
    }
  };

  const handleSelectVehicle = (tNo: string) => {
    const upper = tNo.toUpperCase();
    setTruckNo(upper);
    const matches = vehicles.filter((v) => v.truckNo.trim().toUpperCase() === upper.trim());
    if (matches.length === 1) {
      handleSelectVehicleEntity(matches[0]);
      return;
    }
    setSelectedVehicleId('');
    const lastTrip = [...consignments]
      .filter((c) => c.truckNo?.toUpperCase() === upper.trim())
      .sort((a, b) => (b.cnDate || '').localeCompare(a.cnDate || ''))[0];
    if (lastTrip && lastTrip.driverName) {
      const drvNameLower = (lastTrip.driverName || '').trim().toLowerCase();
      const drvMatch = strictDrivers.find(
        (d) => d.name.trim().toLowerCase() === drvNameLower
      );
      setDriverName(lastTrip.driverName);
      setDriverDlNo(lastTrip.driverDlNo || drvMatch?.dlNo || '');
      setDriverDlExpiry(lastTrip.driverDlExpiry || drvMatch?.dlExpiry || '');
      setDriverMobile(lastTrip.driverMobile || drvMatch?.phone || '');
      setDriverAadhaarNo(lastTrip.driverAadhaarNo || drvMatch?.aadhaarNo || '');
      setSelectedDriverId(drvMatch?.id || '');
    }
  };

  const handleSelectDriverEntity = (found: Driver) => {
    const info = extractDriverAutoFillDetails(found);
    setDriverName(info.name);
    setSelectedDriverId(found.id);
    setDriverDlNo(info.dlNo);
    setDriverDlExpiry(info.dlExpiry);
    setDriverMobile(info.phone);
    setDriverAadhaarNo(info.aadhaarNo);
  };

  const handleSelectDriver = (name: string) => {
    setDriverName(name);
    const clean = name.trim().toLowerCase();
    const matches = strictDrivers.filter((d) => d.name.trim().toLowerCase() === clean);
    if (matches.length === 1) {
      handleSelectDriverEntity(matches[0]);
      return;
    }
    setSelectedDriverId('');
  };

  const handleAddBillingPartyOption = async (partyName: string) => {
    const clean = partyName.trim();
    if (!clean) return;
    const exists = parties.some((p) => p.name.toLowerCase() === clean.toLowerCase());
    if (exists) return;
    await upsertDocument(
      'parties',
      makeSafeDocId('party'),
      {
        name: clean,
        partyType: 'Customer',
        address: '',
        gstin: '',
        pan: '',
        phone: '',
        email: '',
        openingBalance: 0,
        currentBalance: 0,
        balanceType: 'Dr',
        ownerUid,
      },
      true
    );
  };

  const recomputeTotalFreight = (
    nextRateMode: string,
    nextRateStr: string,
    nextNettWtStr: string,
    nextChargedWtStr: string,
    nextOtherStr: string,
    nextLoadingStr: string,
    nextUnloadingStr: string,
    nextReturnStr: string,
    nextSttStr: string,
    nextPaidStr: string
  ) => {
    const rateNum = Number(nextRateStr) || 0;
    const wt = Number(nextChargedWtStr) || Number(nextNettWtStr) || Number(grossWeight) || 0;
    const extras =
      (Number(nextOtherStr) || 0) +
      (Number(nextLoadingStr) || 0) +
      (Number(nextUnloadingStr) || 0) +
      (Number(nextReturnStr) || 0) +
      (Number(nextSttStr) || 0);
    if (rateNum > 0) {
      const base = computeRateModeAmount({
        rateMode: nextRateMode,
        ratePerUnit: rateNum,
        weightMt: wt,
        packages: Number(packages) || 0,
      });
      const calc = Math.round((base + extras) * 100) / 100;
      setTotalFreight(String(calc));
      setToPayAmount(String(Math.max(0, calc - (Number(nextPaidStr) || 0))));
      setHighlightFreightWarning(false);
    }
  };

  const resetForm = () => {
    cnNoDirtyRef.current = false;
    setEditingId(null);
    setEditingBilled(false);
    setEditingInvoiceId('');
    setEditingBilledTaxInvNo('');
    setDivision('FTL');
    setAutoAtomicCn(true);
    setCnNo(nextSequentialCnNo);
    setCnDate(todayISO());
    setDeliveryOffice('');
    setDeliveryType('Party Delivery');
    setFreightMode('To Pay');
    setOriginGstStateCode('19');
    setDestGstStateCode('');
    setStockTransfer(false);
    setBillingPartyName('');
    setSelectedBillingPartyId('');
    setCreditDaysOption('');
    setCustomCreditDays('');
    setValidationError(null);
    setConsignorName('');
    setSelectedConsignorId('');
    setConsignorAddress('');
    setConsignorGstin('');
    setConsigneeName('');
    setSelectedConsigneeId('');
    setConsigneeAddress('');
    setConsigneeGstin('');
    setPackages('');
    setPackageMode('NOS');
    setParticulars('');
    setMultiGoodsItems([]);
    setHasMultiWeight(false);
    setMultiWeights([]);
    setRateMode('Fixed Lorry Freight (Lump Sum)');
    setRatePerUnit('');
    setNettWeight('0');
    setGrossWeight('0');
    setChargedWeight('0');
    setLoadingCharge('0');
    setUnloadingCharge('0');
    setReturnLorryCharge('0');
    setSttCharge('0');
    setOtherCharge('0');
    setTotalFreight('0');
    setHighlightFreightWarning(false);
    setPaidAmount('0');
    setToPayAmount('0');
    setHasVehicleNo(true);
    setHasTaxInvoice(true);
    setHasMultiTaxInv(false);
    setHasMultiEwayBill(false);
    setHasMultiVehicle(false);
    setTaxInvNo('');
    setTaxInvDate('');
    setEwayBillNo('');
    setEwayBillDate('');
    setEwayBillValidUpto('');
    setEwbExtensions([]);
    setEwbTrackerMsg(null);
    setExtraTaxInvoices([]);
    setExtraEwayBills([]);
    setExtraVehicles([]);
    setMultiVehicleRows([]);
    setValueOfGoods('0');
    setTruckNo('');
    setSelectedVehicleId('');
    setFromState('19 - West Bengal');
    setFromDistrict('Kolkata');
    setFromCity('KOLKATA');
    setFromPinCode('700001');
    setFromCountry('India');
    setToState('');
    setToDistrict('');
    setToCity('');
    setToPinCode('');
    setToCountry('India');
    setConsignorPinCode('');
    setConsignorCountry('India');
    setConsigneePinCode('');
    setConsigneeCountry('India');
    setEwayPlace('');
    setEwayPinCode('');
    setEngineNo('');
    setChassisNo('');
    setOwnerName('');
    setSelectedOwnerId('');
    setOwnerMode('S');
    setAdditionalOwners([]);
    setOwnerTdsPct(0);
    setBrokerName('');
    setSelectedBrokerId('');
    setBrokerMode('S');
    setAdditionalBrokers([]);
    setBrokerTdsPct(0);
    setDriverName('');
    setSelectedDriverId('');
    setDriverMode('S');
    setDriverTdsPct(0);
    setDriverDlNo('');
    setDriverDlExpiry('');
    setDriverMobile('');
    setDriverAadhaarNo('');
    setHasMultiDriver(false);
    setExtraDrivers([]);
    setHasMultiKanta(false);
    setKantaSlipNo('');
    setKantaLoadedWt('');
    setKantaUnloadedWt('');
    setKantaSlips([]);
    setEditingHireId(null);
    setCnHireGross('');
    setHasMultiAdvance(false);
    setHireAdvances([DEFAULT_CN_ADV_ROW()]);
    setDeliveryModeCode('P');
    setGstPaidByCode('E');
    setGstPaidBy('Consignee');
    setRiskTakenBy('O');
    setBillToPartyFlag(false);
    setInsurancePolicyNo('');
    setInsurancePolicyDate('');
    setInsuranceAmount('0');
    setHasMultiInsurance(false);
    setExtraInsurances([]);
    setInsuranceStatus('The Customer has not insured the consignment');
    setRemarks('');
    setScannedLrDataUrl('');
    setRefCnNo('');
    setTransportMode('Road');
    setBookingBasis('Party');
    setOriginGstNo('');
    setPrimaryHsn('');
    setBillingGstNo('');
    setDeliverAt('');
    setConsignorHsn('');
    setConsigneeHsn('');
    setPkgDetails('');
    setIsChallanAttached(true);
    setInsuranceCo('');
    setBillAdjustmentDetails('');
    setAddlDetailsEnabled(false);
    setBSaveCnYn('Y');
    setPrintPdfYn('N');
    setBMultiSelections({});
    setLhChallanDate('');
    setLhChallanNo('');
    setLhDetnFrom('');
    setLhDetnTo('');
    setLhDetnDays('0');
    setLhDetnPerDay('0');
    setLhDetnTotal('0');
    setLhWeight('0.000');
    setLhRate('0');
    setLhLoading('0');
    setLhUnloadingDate('');
    setLhUnloadingAmt('0');
    setLhKantaParking('0');
    setLhShortage('0');
    setLhDetention('0');
    setLhRctChlnDt('');
    setLhTds('0');
    setLhBalancePaid('0');
    setLhExtraAdvance('0');
    setLhExtraAdvanceDate('');
    setLhRateMode('WEIGHT');
    setLhDescr('');
    setLhTotExtra('0');
    setLhRemarks('');
    setStaffRupees('0');
    setStaffChallanAmt('0');
    setStaffTravelling('');
    setStaffMisc('');
    setStaffWheels('');
    setStaffNameField('');
    setStaffAdvAmt('0');
    setStaffAdvDate('');
    setStaffPaidAmt('0');
    setStaffPaidDate('');
    setStaffBalAmt('0');
    setStaffBalDate('');
    setBpInsrChrgs('0');
    setBpCollChrgs('0');
    setBpSurcharge('0');
    setBpDetention('0');
    setBpFumigation('0');
    setBpAdvanceAmt('0');
    setBpChequeDate('');
    setBpChequeNo('');
    setBpAdvExAmt('0.00');
    setBpAdvExDate('');
    setBpTdsAmt('0.00');
    setBpPaySlots(Array.from({ length: 12 }, () => ({ amount: '0.00', date: '', chequeNo: '' })));
    setOcrMissingFields([]);
    setOcrFyMismatch(null);
    void deleteIdbObject('drc_draft_lr_ftl_v1');
  };

  const handleLoadForEdit = (cn: ConsignmentNote) => {
    if (!isMasterAdmin && cn.billed) return;
    setEditingId(cn.id);
    setEditingBilled(Boolean(cn.billed));
    setEditingInvoiceId(cn.invoiceId || '');
    setEditingBilledTaxInvNo(cn.billed ? cn.taxInvNo || '' : '');
    setDivision(cn.division === 'LOGISTICS' ? 'LOGISTICS' : 'FTL');
    if (cn.billedAtBranch) setBilledAtBranch(cn.billedAtBranch);
    setAutoAtomicCn(false);
    setCnNo(cn.cnNo);
    setCnDate(cn.cnDate || todayISO());
    setDeliveryOffice(cn.deliveryOffice || '');
    setStockTransfer(Boolean(cn.stockTransfer));
    setBillingPartyName(cn.billingPartyName || cn.consignorName || '');
    if (cn.creditDays && cn.creditDays > 0) {
      if (creditDayPresets.includes(cn.creditDays)) {
        setCreditDaysOption(String(cn.creditDays));
        setCustomCreditDays('');
      } else {
        setCreditDaysOption('custom');
        setCustomCreditDays(String(cn.creditDays));
      }
    } else {
      setCreditDaysOption('');
      setCustomCreditDays('');
    }
    setValidationError(null);
    setConsignorName(cn.consignorName || '');
    setConsignorAddress(cn.consignorAddress || '');
    setConsignorPinCode(cn.consignorPinCode || '');
    setConsignorCountry((cn.consignorCountry as SupportedCountry) || 'India');
    setConsignorGstin(cn.consignorGstin || '');
    setConsigneeName(cn.consigneeName || '');
    setConsigneeAddress(cn.consigneeAddress || '');
    setConsigneePinCode(cn.consigneePinCode || '');
    setConsigneeCountry((cn.consigneeCountry as SupportedCountry) || 'India');
    setConsigneeGstin(cn.consigneeGstin || '');
    setPackages(cn.packages || '');
    setPackageMode(cn.packageMode || 'NOS');
    setParticulars(cn.particulars || '');
    setMultiGoodsItems(cn.multiGoodsItems || []);
    setHasMultiWeight(Boolean(cn.multiWeights && cn.multiWeights.length > 0));
    setMultiWeights(cn.multiWeights || []);
    setRateMode(cn.rateMode || 'Fixed Lorry Freight (Lump Sum)');
    setRatePerUnit(cn.ratePerUnit ? String(cn.ratePerUnit) : '');
    setNettWeight(String(cn.nettWeight ?? 0));
    setGrossWeight(String(cn.grossWeight ?? 0));
    setChargedWeight(String(cn.chargedWeight ?? cn.nettWeight ?? 0));
    setLoadingCharge(String(cn.loadingCharge ?? 0));
    setUnloadingCharge(String(cn.unloadingCharge ?? 0));
    setReturnLorryCharge(String(cn.returnLorryCharge ?? 0));
    setSttCharge(String(cn.sttCharge ?? 0));
    setOtherCharge(String(cn.otherCharge ?? 0));
    setTotalFreight(String(cn.totalFreight ?? 0));
    setPaidAmount(String(cn.paidAmount ?? 0));
    setToPayAmount(String(cn.toPayAmount ?? 0));
    setHasVehicleNo(cn.hasVehicleNo !== false && Boolean(cn.truckNo));
    setHasTaxInvoice(cn.hasTaxInvoice !== false);
    setHasMultiTaxInv(Boolean(cn.extraTaxInvoices && cn.extraTaxInvoices.length > 0));
    setHasMultiEwayBill(
      Boolean(
        cn.hasMultiEwayBill ||
          (cn.extraEwayBills && cn.extraEwayBills.length > 0) ||
          (cn.ewbExtensions && cn.ewbExtensions.length > 0)
      )
    );
    const loadedVehRows: MultiVehicleDetailRow[] =
      cn.multiVehicleRows && cn.multiVehicleRows.length > 0
        ? cn.multiVehicleRows
        : (cn.extraVehicles || []).map((v) => ({ truckNo: v, transshipmentPoint: '', hireAmount: 0 }));
    setHasMultiVehicle(Boolean(cn.hasMultiVehicle || loadedVehRows.length > 0));
    setTaxInvNo(cn.taxInvNo || '');
    setTaxInvDate(cn.taxInvDate || '');
    setEwayBillNo(cn.ewayBillNo || '');
    setEwayBillDate(cn.ewayBillDate || '');
    setEwayBillValidUpto(cn.ewayBillValidUpto || '');
    setEwbExtensions(Array.isArray(cn.ewbExtensions) ? cn.ewbExtensions : []);
    setEwayPlace(cn.ewayPlace || '');
    setEwayPinCode(cn.ewayPinCode || '');
    setEwbTrackerMsg(null);
    setExtraTaxInvoices(cn.extraTaxInvoices || []);
    setExtraEwayBills(cn.extraEwayBills || []);
    setExtraVehicles(cn.extraVehicles || loadedVehRows.map((r) => r.truckNo).filter(Boolean));
    setMultiVehicleRows(loadedVehRows);
    setValueOfGoods(String(cn.valueOfGoods ?? 0));
    setTruckNo(cn.truckNo || '');
    setFromState(cn.fromState || '19 - West Bengal');
    setFromDistrict(cn.fromDistrict || 'Kolkata');
    setFromCity(cn.fromCity || 'KOLKATA');
    setFromPinCode(cn.fromPinCode || '');
    setFromCountry((cn.fromCountry as SupportedCountry) || 'India');
    setToState(cn.toState || '');
    setToDistrict(cn.toDistrict || '');
    setToCity(cn.toCity || '');
    setToPinCode(cn.toPinCode || '');
    setToCountry((cn.toCountry as SupportedCountry) || 'India');
    setEngineNo(cn.engineNo || '');
    setChassisNo(cn.chassisNo || '');
    setOwnerName(cn.ownerName || '');
    const loadedOwners = Array.isArray(cn.additionalOwners) ? cn.additionalOwners : [];
    setAdditionalOwners(loadedOwners);
    setOwnerMode(cn.ownerMode || (loadedOwners.length > 0 ? 'M' : 'S'));
    setOwnerTdsPct(Number(cn.ownerTdsPct || 0));
    setBrokerName(cn.brokerName || '');
    const loadedBrokers = Array.isArray(cn.additionalBrokers) ? cn.additionalBrokers : [];
    setAdditionalBrokers(loadedBrokers);
    setBrokerMode(cn.brokerMode || (loadedBrokers.length > 0 ? 'M' : 'S'));
    setBrokerTdsPct(Number(cn.brokerTdsPct || 0));
    setDriverName(cn.driverName || '');
    setDriverDlNo(cn.driverDlNo || '');
    setDriverDlExpiry(cn.driverDlExpiry || '');
    setDriverMobile(cn.driverMobile || '');
    setDriverAadhaarNo(cn.driverAadhaarNo || '');
    const loadedDrivers = Array.isArray(cn.extraDrivers) ? cn.extraDrivers : [];
    setHasMultiDriver(Boolean(cn.hasMultiDriver || loadedDrivers.length > 0));
    setDriverMode(cn.driverMode || (cn.hasMultiDriver || loadedDrivers.length > 0 ? 'M' : 'S'));
    setDriverTdsPct(Number(cn.driverTdsPct || 0));
    setExtraDrivers(loadedDrivers);
    setHasMultiKanta(Boolean(cn.hasMultiKanta || (cn.kantaSlips && cn.kantaSlips.length > 0)));
    setKantaSlipNo(cn.kantaSlipNo || '');
    setKantaLoadedWt(cn.kantaLoadedWt ? String(cn.kantaLoadedWt) : '');
    setKantaUnloadedWt(cn.kantaUnloadedWt ? String(cn.kantaUnloadedWt) : '');
    setKantaSlips(Array.isArray(cn.kantaSlips) ? cn.kantaSlips : []);
    const matchedLh = lorryHires.find(
      (lh) => (lh.cnNo || '').trim().toLowerCase() === (cn.cnNo || '').trim().toLowerCase()
    );
    if (matchedLh) {
      setEditingHireId(matchedLh.id);
      setCnHireGross(matchedLh.hireAmount ? String(matchedLh.hireAmount) : '');
      const lhAdvs =
        matchedLh.advances && matchedLh.advances.length > 0
          ? matchedLh.advances
          : [DEFAULT_CN_ADV_ROW()];
      setHireAdvances(lhAdvs);
      setHasMultiAdvance(Boolean(matchedLh.hasMultiAdvance || lhAdvs.length > 1));
    } else {
      setEditingHireId(null);
      setCnHireGross('');
      setHireAdvances([DEFAULT_CN_ADV_ROW()]);
      setHasMultiAdvance(false);
    }
    setDeliveryModeCode(((cn.deliveryModeCode || 'P') as 'P' | 'G' | 'D'));
    setDeliveryType(
      (cn.deliveryType ||
        (cn.deliveryModeCode === 'D'
          ? 'Door Delivery'
          : cn.deliveryModeCode === 'G'
            ? 'Godown Delivery'
            : 'Party Delivery')) as
        | 'Door Delivery'
        | 'Port Delivery'
        | 'Party Delivery'
        | 'Godown Delivery'
    );
    setFreightMode(
      (cn.freightMode ||
        (cn.billToPartyFlag
          ? 'To Be Billed'
          : Number(cn.paidAmount || 0) > 0 && Number(cn.toPayAmount || 0) === 0
            ? 'Paid'
            : 'To Pay')) as 'To Pay' | 'Paid' | 'To Be Billed'
    );
    setOriginGstStateCode(
      cn.originGstStateCode ||
        inferGstStateCodeAndName({
          gstin: cn.consignorGstin || '',
          state: cn.fromState || '',
          city: cn.fromCity || '',
        }).code ||
        '19'
    );
    setDestGstStateCode(
      cn.destGstStateCode ||
        inferGstStateCodeAndName({
          gstin: cn.consigneeGstin || '',
          state: cn.toState || '',
          city: cn.toCity || '',
        }).code ||
        ''
    );
    const rawGst = String(cn.gstPaidBy || 'Consignee').trim();
    setGstPaidBy(rawGst.startsWith('Consignee') ? 'Consignee' : rawGst);
    setGstPaidByCode(
      ((cn.gstPaidByCode ||
        (rawGst.toLowerCase().includes('consignor')
          ? 'R'
          : rawGst.toLowerCase().includes('transporter')
            ? 'T'
            : 'E')) as 'E' | 'R' | 'T')
    );
    setRiskTakenBy(((cn.riskTakenBy || 'O') as 'O' | 'C' | 'I'));
    setBillToPartyFlag(Boolean(cn.billToPartyFlag));
    setInsurancePolicyNo(cn.insurancePolicyNo || '');
    setInsurancePolicyDate(cn.insurancePolicyDate || '');
    setInsuranceAmount(String(cn.insuranceAmount ?? 0));
    setHasMultiInsurance(Boolean(cn.extraInsurances && cn.extraInsurances.length > 0));
    setExtraInsurances(cn.extraInsurances || []);
    setInsuranceStatus(cn.insuranceStatus || 'The Customer has not insured the consignment');
    setRemarks(cn.remarks || '');
    setScannedLrDataUrl(cn.scannedLrDataUrl || '');
    const ed = (cn.extra_data && typeof cn.extra_data === 'object' ? cn.extra_data : {}) as Record<string, unknown>;
    setRefCnNo(cn.refCnNo || String(ed.refCnNo || ''));
    setTransportMode(cn.transportMode || String(ed.transportMode || 'Road'));
    setBookingBasis(cn.bookingBasis || String(ed.bookingBasis || 'Party'));
    setOriginGstNo(String(ed.originGstNo || ''));
    setPrimaryHsn(String(ed.primaryHsn || ''));
    setBillingGstNo(String(ed.billingGstNo || ''));
    setDeliverAt(cn.deliverAt || cn.deliveryOffice || String(ed.deliverAt || ''));
    setConsignorHsn(cn.consignorHsn || String(ed.consignorHsn || ''));
    setConsigneeHsn(cn.consigneeHsn || String(ed.consigneeHsn || ''));
    setPkgDetails(String(ed.pkgDetails || ''));
    setIsChallanAttached(cn.isChallanAttached !== false);
    setInsuranceCo(cn.insuranceCo || String(ed.insuranceCo || ''));
    setBillAdjustmentDetails(cn.billAdjustmentDetails || String(ed.billAdjustmentDetails || ''));
    setAddlDetailsEnabled(Boolean(cn.addlDetailsEnabled));
    setBSaveCnYn(ed.bSaveCnYn === 'N' ? 'N' : 'Y');
    setPrintPdfYn(ed.printPdfYn === 'Y' ? 'Y' : 'N');
    setBMultiSelections(
      ed.bMultiSelections && typeof ed.bMultiSelections === 'object'
        ? (ed.bMultiSelections as Record<string, string[]>)
        : {}
    );
    const lh = (ed.lorryHireDetails && typeof ed.lorryHireDetails === 'object' ? ed.lorryHireDetails : {}) as Record<string, unknown>;
    setLhChallanDate(String(lh.challanDate || ''));
    setLhChallanNo(String(lh.challanNo || ''));
    setLhDetnFrom(String(lh.detnFrom || ''));
    setLhDetnTo(String(lh.detnTo || ''));
    setLhDetnDays(String(lh.detnDays ?? '0'));
    setLhDetnPerDay(String(lh.detnPerDay ?? '0'));
    setLhDetnTotal(String(lh.detnTotal ?? '0'));
    setLhWeight(String(lh.weight ?? cn.nettWeight ?? '0.000'));
    setLhRate(String(lh.rate ?? '0'));
    setLhLoading(String(lh.loading ?? '0'));
    setLhUnloadingDate(String(lh.unloadingDate || ''));
    setLhUnloadingAmt(String(lh.unloadingAmt ?? '0'));
    setLhKantaParking(String(lh.kantaParking ?? '0'));
    setLhShortage(String(lh.shortage ?? '0'));
    setLhDetention(String(lh.detention ?? '0'));
    setLhRctChlnDt(String(lh.rctChlnDt || ''));
    setLhTds(String(lh.tds ?? '0'));
    setLhBalancePaid(String(lh.balancePaid ?? '0'));
    setLhExtraAdvance(String(lh.extraAdvance ?? '0'));
    setLhExtraAdvanceDate(String(lh.extraAdvanceDate || ''));
    setLhRateMode(String(lh.rateMode || 'WEIGHT'));
    setLhDescr(String(lh.descr || ''));
    setLhTotExtra(String(lh.totExtra ?? '0'));
    setLhRemarks(String(lh.remarks || ''));
    const st = (ed.staffDetails && typeof ed.staffDetails === 'object' ? ed.staffDetails : {}) as Record<string, unknown>;
    setStaffRupees(String(st.rupees ?? '0'));
    setStaffChallanAmt(String(st.challanAmt ?? '0'));
    setStaffTravelling(String(st.travelling || ''));
    setStaffMisc(String(st.misc || ''));
    setStaffWheels(String(st.wheels || ''));
    setStaffNameField(String(st.staffName || ''));
    setStaffAdvAmt(String(st.advAmt ?? '0'));
    setStaffAdvDate(String(st.advDate || ''));
    setStaffPaidAmt(String(st.paidAmt ?? '0'));
    setStaffPaidDate(String(st.paidDate || ''));
    setStaffBalAmt(String(st.balAmt ?? '0'));
    setStaffBalDate(String(st.balDate || ''));
    const bp = (ed.billDetailsParty && typeof ed.billDetailsParty === 'object' ? ed.billDetailsParty : {}) as Record<string, unknown>;
    setBpInsrChrgs(String(bp.insrChrgs ?? '0'));
    setBpCollChrgs(String(bp.collChrgs ?? '0'));
    setBpSurcharge(String(bp.surcharge ?? '0'));
    setBpDetention(String(bp.detention ?? '0'));
    setBpFumigation(String(bp.fumigation ?? '0'));
    setBpAdvanceAmt(String(bp.advanceAmt ?? '0'));
    setBpChequeDate(String(bp.chequeDate || ''));
    setBpChequeNo(String(bp.chequeNo || ''));
    setBpAdvExAmt(String(bp.advExAmt ?? '0.00'));
    setBpAdvExDate(String(bp.advExDate || ''));
    setBpTdsAmt(String(bp.tdsAmt ?? '0.00'));
    const savedSlots = Array.isArray(bp.paySlots) ? bp.paySlots : [];
    setBpPaySlots(
      Array.from({ length: 12 }, (_, idx) => {
        const s = (savedSlots[idx] || {}) as Record<string, unknown>;
        return {
          amount: String(s.amount ?? '0.00'),
          date: String(s.date || ''),
          chequeNo: String(s.chequeNo || ''),
        };
      })
    );
    cnNoDirtyRef.current = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleFoxProCnRecall = async (
    rawQuery: string,
    trigger: 'enter' | 'blur' | 'click' | 'bar'
  ) => {
    const query = rawQuery.trim();
    if (!query) return;
    if (trigger === 'blur' && (editingId || !cnNoDirtyRef.current)) return;

    const branchShortCode =
      (billedAtBranch || branchPrefix || 'KOL')
        .replace(/[^A-Z0-9]/gi, '')
        .slice(0, 3)
        .toUpperCase() || 'KOL';

    const match = await recallCnWithIdbFallback({
      query,
      activeBranchShort: branchShortCode,
      activeFy,
      consignments,
      lorryHires,
      divisionMode: 'FTL',
    });

    if (match?.cnRecord) {
      if (!isMasterAdmin && match.cnRecord.billed) {
        playAlertBeep();
        setValidationError(
          `C/N ${match.cnRecord.cnNo} is already billed (Locked — Master Admin required to edit).`
        );
        return;
      }
      handleLoadForEdit(match.cnRecord);
      setDirectCnSearch(match.cnRecord.cnNo);
      setValidationError(null);
      setShareStatusMsg(`Recalled C/N ${match.cnRecord.cnNo} for viewing / printing / editing.`);
      playVerifiedBeep();
      return;
    }

    if (trigger === 'bar') {
      playAlertBeep();
      setValidationError(`No saved Consignment Note matching "${rawQuery}".`);
    } else if (trigger !== 'blur') {
      cnNoDirtyRef.current = true;
      setAutoAtomicCn(false);
      setValidationError(null);
      setShareStatusMsg(
        `No saved C/N found for "${rawQuery}". Ready as new entry for ${cnNo.trim() || rawQuery}.`
      );
    }
  };

  const validateMandatoryFields = (): boolean => {
    if (!billingPartyName.trim()) {
      setValidationError(
        'LOCKED: Select a Mandatory "Billing Party" before saving, previewing, or billing this Consignment Note.'
      );
      return false;
    }
    if (!resolvedCreditDays || resolvedCreditDays <= 0) {
      setValidationError(
        'LOCKED: Select Mandatory "Payment Credit Days" (10, 15, 20, 30, or custom days) before proceeding.'
      );
      return false;
    }
    if (consignorGstin.trim()) {
      const c1 = validateIndianGstin(consignorGstin);
      if (!c1.valid) {
        playAlertBeep();
        setValidationError(`Blocked: Consignor GSTIN invalid — ${c1.error}`);
        return false;
      }
    }
    if (consigneeGstin.trim()) {
      const c2 = validateIndianGstin(consigneeGstin);
      if (!c2.valid) {
        playAlertBeep();
        setValidationError(`Blocked: Consignee GSTIN invalid — ${c2.error}`);
        return false;
      }
    }
    setValidationError(null);
    return true;
  };

  const buildPayload = (resolvedCnNo?: string): Omit<ConsignmentNote, 'id' | 'createdAt' | 'updatedAt'> => ({
    cnNo: (resolvedCnNo || cnNo).trim().slice(0, 40),
    cnDate,
    financialYear: resolveSaveFinancialYear(activeFy, cnDate),
    division,
    billedAtBranch: billedAtBranch.trim().slice(0, 80),
    deliveryOffice: deliveryOffice.trim().slice(0, 200),
    deliveryType,
    freightMode,
    originGstStateCode: originGstStateCode.trim().slice(0, 10),
    destGstStateCode: destGstStateCode.trim().slice(0, 10),
    stockTransfer,
    billingPartyName: billingPartyName.trim().slice(0, 180),
    billToPartyFlag,
    creditDays: resolvedCreditDays,
    consignorName: consignorName.trim().slice(0, 180),
    consignorAddress: consignorAddress.trim().slice(0, 350),
    consignorPinCode: consignorPinCode.trim(),
    consignorCountry,
    consignorGstin: consignorGstin.trim().slice(0, 24),
    consigneeName: consigneeName.trim().slice(0, 180),
    consigneeAddress: consigneeAddress.trim().slice(0, 350),
    consigneePinCode: consigneePinCode.trim(),
    consigneeCountry,
    consigneeGstin: consigneeGstin.trim().slice(0, 24),
    packages: packages.trim().slice(0, 40),
    packageMode: packageMode.trim().slice(0, 60),
    particulars:
      packageMode === 'MULTI' && multiGoodsItems.length > 0 && !particulars.trim()
        ? multiGoodsItems
            .map((g) => `${g.packages || 1} ${g.packageMode || ''} ${g.description}`.trim())
            .filter(Boolean)
            .join('; ')
            .slice(0, 400)
        : particulars.trim().slice(0, 400),
    ...(multiGoodsItems.length > 0
      ? {
          multiGoodsItems: multiGoodsItems
            .filter((g) => g.description.trim() || Number(g.packages) > 0)
            .slice(0, 50)
            .map((g) => ({
              description: g.description.trim().slice(0, 140),
              packages: Number(g.packages) || 0,
              packageMode: (g.packageMode || 'NOS').trim().slice(0, 40),
              weightKg: Number(g.weightKg) || 0,
              ...(g.hsnCode ? { hsnCode: g.hsnCode.trim().slice(0, 20) } : {}),
            })),
        }
      : {}),
    ...(hasMultiWeight && multiWeights.length > 0
      ? {
          multiWeights: multiWeights
            .filter((w) => Number(w.actualWeightKg) > 0 || Number(w.chargedWeightKg) > 0)
            .slice(0, 50)
            .map((w) => ({
              label: (w.label || 'Lot').trim().slice(0, 80),
              actualWeightKg: Number(w.actualWeightKg) || 0,
              grossWeightKg: Number(w.grossWeightKg) || 0,
              chargedWeightKg: Number(w.chargedWeightKg) || 0,
            })),
        }
      : {}),
    rateMode: rateMode.trim().slice(0, 80),
    ratePerUnit: Number(ratePerUnit) || 0,
    nettWeight: Number(nettWeight) || 0,
    grossWeight: Number(grossWeight) || 0,
    chargedWeight: Number(chargedWeight) || Number(nettWeight) || 0,
    loadingCharge: Number(loadingCharge) || 0,
    unloadingCharge: Number(unloadingCharge) || 0,
    returnLorryCharge: Number(returnLorryCharge) || 0,
    sttCharge: Number(sttCharge) || 0,
    otherCharge: Number(otherCharge) || 0,
    totalFreight: Number(totalFreight) || 0,
    paidAmount: Number(paidAmount) || 0,
    toPayAmount: Number(toPayAmount) || 0,
    hasVehicleNo,
    hasTaxInvoice,
    hasMultiEwayBill,
    hasMultiVehicle: hasVehicleNo && hasMultiVehicle,
    taxInvNo: hasTaxInvoice ? taxInvNo.trim().slice(0, 80) : '',
    taxInvDate: hasTaxInvoice ? taxInvDate.trim().slice(0, 20) : '',
    ewayBillNo: ewayBillNo.trim().slice(0, 60),
    ewayBillDate: ewayBillDate.trim().slice(0, 20),
    ewayBillValidUpto: ewayBillValidUpto.trim().slice(0, 30),
    ewayPlace: ewayPlace.trim().slice(0, 120),
    ewayPinCode: ewayPinCode.trim().slice(0, 10),
    ...(ewbExtensions.filter((ex) => ex.validUpto.trim() || ex.extendedDate.trim()).length > 0
      ? {
          ewbExtensions: ewbExtensions
            .filter((ex) => ex.validUpto.trim() || ex.extendedDate.trim())
            .slice(0, 100)
            .map((ex, idx) => ({
              extNo: idx + 1,
              extendedDate: (ex.extendedDate || todayISO()).trim().slice(0, 20),
              validUpto: (ex.validUpto || '').trim().slice(0, 30),
              ...(ex.reason ? { reason: ex.reason.trim().slice(0, 160) } : {}),
            })),
        }
      : { ewbExtensions: [] }),
    extraTaxInvoices:
      hasTaxInvoice && (hasMultiTaxInv || extraTaxInvoices.length > 0)
        ? extraTaxInvoices
            .filter((x) => x.no.trim())
            .slice(0, 50)
            .map((x) => ({
              no: x.no.trim(),
              date: x.date.trim(),
              value: Number(x.value) || 0,
            }))
        : [],
    extraEwayBills: hasMultiEwayBill
      ? extraEwayBills
          .filter((x) => x.no.trim())
          .slice(0, 50)
          .map((x) => ({
            no: x.no.trim(),
            date: x.date.trim(),
            ...(x.validUpto ? { validUpto: x.validUpto.trim() } : {}),
          }))
      : [],
    extraVehicles:
      hasVehicleNo && hasMultiVehicle
        ? Array.from(
            new Set([
              ...multiVehicleRows.map((r) => r.truckNo.trim().toUpperCase()),
              ...extraVehicles.map((v) => v.trim().toUpperCase()),
            ])
          )
            .filter(Boolean)
            .slice(0, 30)
        : [],
    multiVehicleRows:
      hasVehicleNo && hasMultiVehicle
        ? multiVehicleRows
            .filter((r) => r.truckNo.trim())
            .slice(0, 50)
            .map((r) => ({
              truckNo: r.truckNo.trim().toUpperCase().slice(0, 30),
              transshipmentPoint: (r.transshipmentPoint || '').trim().slice(0, 120),
              hireAmount: Number(r.hireAmount) || 0,
            }))
        : [],
    valueOfGoods: Number(valueOfGoods) || 0,
    truckNo: hasVehicleNo ? truckNo.trim().toUpperCase().slice(0, 30) : '',
    fromState: fromState.trim().slice(0, 80),
    fromDistrict: fromDistrict.trim().slice(0, 80),
    fromCity: (fromCity || fromDistrict).trim().slice(0, 120),
    fromPinCode: fromPinCode.trim(),
    fromCountry,
    toState: toState.trim().slice(0, 80),
    toDistrict: toDistrict.trim().slice(0, 80),
    toCity: (toCity || toDistrict).trim().slice(0, 120),
    toPinCode: toPinCode.trim(),
    toCountry,
    engineNo: hasVehicleNo ? engineNo.trim().slice(0, 40) : '',
    chassisNo: hasVehicleNo ? chassisNo.trim().slice(0, 40) : '',
    ownerName: hasVehicleNo ? ownerName.trim().slice(0, 140) : '',
    ownerMode,
    additionalOwners: ownerMode === 'M' ? additionalOwners.filter((o) => o.name.trim()).slice(0, 20) : [],
    ownerTdsPct: Number(ownerTdsPct) || 0,
    brokerName: brokerName.trim().slice(0, 140),
    brokerMode,
    additionalBrokers: brokerMode === 'M' ? additionalBrokers.filter((b) => b.name.trim()).slice(0, 20) : [],
    brokerTdsPct: Number(brokerTdsPct) || 0,
    driverName: hasVehicleNo ? driverName.trim().slice(0, 140) : '',
    driverMode: hasMultiDriver || driverMode === 'M' ? 'M' : 'S',
    driverTdsPct: Number(driverTdsPct) || 0,
    driverDlNo: hasVehicleNo ? driverDlNo.trim().slice(0, 40) : '',
    driverDlExpiry: hasVehicleNo ? driverDlExpiry.trim().slice(0, 24) : '',
    driverMobile: hasVehicleNo ? driverMobile.trim().slice(0, 24) : '',
    driverAadhaarNo: hasVehicleNo ? driverAadhaarNo.trim().slice(0, 24) : '',
    hasMultiDriver: hasVehicleNo && (hasMultiDriver || driverMode === 'M'),
    extraDrivers:
      hasVehicleNo && (hasMultiDriver || driverMode === 'M')
        ? extraDrivers
            .filter((d) => d.name.trim() || (d.mobile || '').trim())
            .slice(0, 30)
            .map((d) => ({
              name: d.name.trim().slice(0, 140),
              mobile: (d.mobile || '').trim().slice(0, 24),
              dlNo: (d.dlNo || '').trim().toUpperCase().slice(0, 40),
              dlExpiry: (d.dlExpiry || '').trim().slice(0, 20),
              aadhaarNo: (d.aadhaarNo || '').trim().slice(0, 24),
              pan: (d.pan || '').trim().toUpperCase().slice(0, 20),
              bankName: (d.bankName || '').trim().slice(0, 80),
              bankAccountNo: (d.bankAccountNo || '').trim().slice(0, 40),
              bankIfsc: (d.bankIfsc || '').trim().toUpperCase().slice(0, 20),
              tdsRatePct: Number(d.tdsRatePct) || 0,
            }))
        : [],
    hasMultiKanta,
    kantaSlipNo: kantaSlipNo.trim().slice(0, 60),
    kantaLoadedWt: Number(kantaLoadedWt) || 0,
    kantaUnloadedWt: Number(kantaUnloadedWt) || 0,
    kantaShortageWt: computeKantaTotals({
      primaryLoaded: Number(kantaLoadedWt) || 0,
      primaryUnloaded: Number(kantaUnloadedWt) || 0,
      hasMultiKanta,
      slips: kantaSlips,
    }).totalShortageMt,
    kantaSlips: hasMultiKanta
      ? kantaSlips
          .filter((s) => s.slipNo.trim() || Number(s.loadedWtMt) > 0 || Number(s.unloadedWtMt) > 0)
          .slice(0, 50)
          .map((s) => ({
            slipNo: s.slipNo.trim().toUpperCase().slice(0, 60),
            slipDate: (s.slipDate || '').trim().slice(0, 20),
            loadedWtMt: Number(s.loadedWtMt) || 0,
            unloadedWtMt: Number(s.unloadedWtMt) || 0,
            shortageWtMt: Math.max(
              0,
              Math.round(((Number(s.loadedWtMt) || 0) - (Number(s.unloadedWtMt) || 0)) * 1000) / 1000
            ),
          }))
      : [],
    deliveryModeCode,
    gstPaidByCode,
    gstPaidBy: gstPaidBy.slice(0, 40),
    riskTakenBy,
    insurancePolicyNo: insurancePolicyNo.trim().slice(0, 60),
    insurancePolicyDate: insurancePolicyDate.trim().slice(0, 24),
    insuranceAmount: Number(insuranceAmount) || 0,
    ...(hasMultiInsurance && extraInsurances.length > 0
      ? {
          extraInsurances: extraInsurances
            .filter((ins) => ins.policyNo.trim() || Number(ins.amount) > 0)
            .slice(0, 50)
            .map((ins) => ({
              policyNo: ins.policyNo.trim().slice(0, 60),
              policyDate: (ins.policyDate || '').trim().slice(0, 24),
              amount: Number(ins.amount) || 0,
            })),
        }
      : {}),
    insuranceStatus: insurancePolicyNo.trim()
      ? `Insured (Policy: ${insurancePolicyNo.trim()})`
      : insuranceStatus.slice(0, 80),
    insuranceCo: insuranceCo.trim().slice(0, 120),
    refCnNo: refCnNo.trim().slice(0, 60),
    transportMode,
    bookingBasis,
    payBasis: freightMode === 'Paid' ? 'Paid' : freightMode === 'To Be Billed' ? 'TBB' : 'To-Pay',
    consignorHsn: consignorHsn.trim().slice(0, 24),
    consigneeHsn: consigneeHsn.trim().slice(0, 24),
    deliverAt: (deliverAt || deliveryOffice).trim().slice(0, 160),
    isChallanAttached,
    billAdjustmentDetails: billAdjustmentDetails.trim().slice(0, 240),
    addlDetailsEnabled,
    remarks: remarks.trim().slice(0, 1200),
    scannedLrDataUrl: scannedLrDataUrl || '',
    extra_data: {
      refCnNo: refCnNo.trim(),
      transportMode,
      bookingBasis,
      originGstNo: originGstNo.trim(),
      primaryHsn: primaryHsn.trim(),
      billingGstNo: billingGstNo.trim(),
      deliverAt: (deliverAt || deliveryOffice).trim(),
      consignorHsn: consignorHsn.trim(),
      consigneeHsn: consigneeHsn.trim(),
      pkgDetails: pkgDetails.trim(),
      insuranceCo: insuranceCo.trim(),
      billAdjustmentDetails: billAdjustmentDetails.trim(),
      bSaveCnYn,
      printPdfYn,
      bMultiSelections,
      lorryHireDetails: {
        challanDate: lhChallanDate,
        challanNo: lhChallanNo.trim(),
        detnFrom: lhDetnFrom,
        detnTo: lhDetnTo,
        detnDays: Number(lhDetnDays) || 0,
        detnPerDay: Number(lhDetnPerDay) || 0,
        detnTotal: Number(lhDetnTotal) || 0,
        weight: Number(lhWeight) || 0,
        rate: Number(lhRate) || 0,
        loading: Number(lhLoading) || 0,
        unloadingDate: lhUnloadingDate,
        unloadingAmt: Number(lhUnloadingAmt) || 0,
        kantaParking: Number(lhKantaParking) || 0,
        shortage: Number(lhShortage) || 0,
        detention: Number(lhDetention) || 0,
        rctChlnDt: lhRctChlnDt,
        tds: Number(lhTds) || 0,
        balancePaid: Number(lhBalancePaid) || 0,
        extraAdvance: Number(lhExtraAdvance) || 0,
        extraAdvanceDate: lhExtraAdvanceDate,
        rateMode: lhRateMode,
        descr: lhDescr,
        totExtra: Number(lhTotExtra) || 0,
        remarks: lhRemarks.trim(),
      },
      staffDetails: {
        rupees: Number(staffRupees) || 0,
        challanAmt: Number(staffChallanAmt) || 0,
        travelling: staffTravelling.trim(),
        misc: staffMisc.trim(),
        wheels: staffWheels.trim(),
        staffName: staffNameField.trim(),
        advAmt: Number(staffAdvAmt) || 0,
        advDate: staffAdvDate,
        paidAmt: Number(staffPaidAmt) || 0,
        paidDate: staffPaidDate,
        balAmt: Number(staffBalAmt) || 0,
        balDate: staffBalDate,
      },
      billDetailsParty: {
        insrChrgs: Number(bpInsrChrgs) || 0,
        collChrgs: Number(bpCollChrgs) || 0,
        surcharge: Number(bpSurcharge) || 0,
        detention: Number(bpDetention) || 0,
        fumigation: Number(bpFumigation) || 0,
        advanceAmt: Number(bpAdvanceAmt) || 0,
        chequeDate: bpChequeDate,
        chequeNo: bpChequeNo.trim(),
        advExAmt: Number(bpAdvExAmt) || 0,
        advExDate: bpAdvExDate,
        tdsAmt: Number(bpTdsAmt) || 0,
        paySlots: bpPaySlots,
      },
    },
    ...(editingBilled && editingBilledTaxInvNo && !hasTaxInvoice ? { taxInvNo: editingBilledTaxInvNo } : {}),
    billed: editingBilled,
    invoiceId: editingBilled ? editingInvoiceId : '',
    branchCode: activeBranchCode,
    createdByStaff: activeStaffCode,
    ownerUid,
  });

  const handleSave = async (e: React.FormEvent, andSendToBilling = false) => {
    e.preventDefault();
    if (!validateMandatoryFields()) return;
    if (
      (!autoAtomicCn && !cnNo.trim()) ||
      !consignorName.trim() ||
      !consigneeName.trim() ||
      (hasVehicleNo && !truckNo.trim())
    ) {
      setValidationError(
        hasVehicleNo
          ? 'Please fill mandatory C/N, Consignor, Consignee, and Primary Truck fields (or toggle Input Vehicle No? to No).'
          : 'Please fill mandatory C/N, Consignor, and Consignee fields.'
      );
      return;
    }
    setSaving(true);
    try {
      let finalCnNo = cnNo.trim();
      if (!editingId && autoAtomicCn && !cnNoDirtyRef.current) {
        const { formattedNo } = await reserveNextSerialNumber({
          type: 'cn',
          fy: activeFy,
          branchCode: activeBranchCode,
          staffCode: activeStaffCode,
          ownerUid,
        });
        finalCnNo =
          extractTrailingSerialNumber(nextSequentialCnNo) > extractTrailingSerialNumber(formattedNo)
            ? nextSequentialCnNo
            : formattedNo;
      }

      const id = editingId || makeSafeDocId('cn');
      const payload = buildPayload(finalCnNo);
      await upsertDocument('consignments', id, payload, !editingId);

      // Sync linked Lorry Hire & Advances if Hire Gross or Advance entered
      const extraVehHire = payload.hasMultiVehicle
        ? (payload.multiVehicleRows || []).reduce((s, r) => s + (Number(r.hireAmount) || 0), 0)
        : 0;
      const baseHireNum = Number(cnHireGross || 0) || extraVehHire;
      const cappedAdvs = hireAdvances
        .filter((a) => Number(a.amount || 0) > 0 || (a.accountName || '').trim())
        .slice(0, 50)
        .map((a) => ({
          payeeType: a.payeeType || 'Driver',
          accountName: (a.accountName || '').trim(),
          holderName: (a.holderName || a.accountName || '').trim(),
          bankName: a.bankName || '',
          bankAccountNo: a.bankAccountNo || '',
          bankIfsc: a.bankIfsc || '',
          upiId: a.upiId || '',
          refNo: (a.refNo || '').trim(),
          advanceDate: a.advanceDate || cnDate,
          mode: a.mode || 'NEFT',
          amount: Number(a.amount || 0),
        }));
      const totalAdvPaid = roundPaise(
        cappedAdvs.reduce((s, a) => s + (Number(a.amount) || 0), 0)
      );
      const extraAdvNum = Math.max(0, roundPaise(Number(lhExtraAdvance) || 0));
      const lhLoadNum = Math.max(0, roundPaise(Number(lhLoading) || 0));
      const lhUnloadNum = Math.max(0, roundPaise(Number(lhUnloadingAmt) || 0));
      const lhParkNum = Math.max(0, roundPaise(Number(lhKantaParking) || 0));
      const lhShortNum = Math.max(0, roundPaise(Number(lhShortage) || 0));
      const lhDetNum = Math.max(0, roundPaise(Number(lhDetention) || Number(lhDetnTotal) || 0));
      const lhTdsNum = Math.max(0, roundPaise(Number(lhTds) || 0));
      if (baseHireNum > 0 || totalAdvPaid > 0 || extraAdvNum > 0 || lhDetNum > 0 || editingHireId) {
        const lhId = editingHireId || makeSafeDocId('lh');
        const existingLh = editingHireId ? lorryHires.find((lh) => lh.id === editingHireId) : undefined;
        const effectiveHire = baseHireNum > 0 ? baseHireNum : Number(existingLh?.hireAmount || 0);
        const calcLh = computeLorryNetPayable({
          hireAmount: effectiveHire,
          advancePaid: totalAdvPaid,
          extraAdvanceAmt: extraAdvNum,
          commissionAmount: Number(existingLh?.commissionAmount || 0),
          loadingCharge: lhLoadNum,
          unloadingCharge: lhUnloadNum,
          parkingCharge: lhParkNum,
          kataCharge: Number(existingLh?.kataCharge || 0),
          detentionCharge: lhDetNum,
          haltingCharge: Number(existingLh?.haltingCharge || 0),
          shortageCharge: lhShortNum,
          damageCharge: Number(existingLh?.damageCharge || 0),
          tdsAmount: lhTdsNum,
        });
        const alreadyBalPaid = Number(existingLh?.balancePaidAmt || 0);
        const balPayable = existingLh?.balancePaid
          ? 0
          : Math.max(0, roundPaise(calcLh.balancePayable - alreadyBalPaid));
        const lhPayload: Record<string, unknown> = {
          cnNo: finalCnNo,
          cnDate: payload.cnDate,
          financialYear: payload.financialYear,
          division: payload.division || 'FTL',
          truckNo: payload.truckNo || 'UNASSIGNED',
          hasMultiVehicle: payload.hasMultiVehicle,
          extraVehicles: payload.extraVehicles,
          multiVehicleRows: payload.multiVehicleRows,
          ownerName: payload.ownerName || '',
          ownerMode: payload.ownerMode || 'S',
          additionalOwners: payload.additionalOwners || [],
          ownerTdsPct: payload.ownerTdsPct || 0,
          brokerName: payload.brokerName || '',
          brokerMode: payload.brokerMode || 'S',
          additionalBrokers: payload.additionalBrokers || [],
          brokerTdsPct: payload.brokerTdsPct || 0,
          driverName: payload.driverName || '',
          driverMode: payload.driverMode || 'S',
          driverTdsPct: payload.driverTdsPct || 0,
          driverMobile: payload.driverMobile || '',
          driverDlNo: payload.driverDlNo || '',
          driverDlExpiry: payload.driverDlExpiry || '',
          driverAadhaarNo: payload.driverAadhaarNo || '',
          hasMultiDriver: payload.hasMultiDriver,
          extraDrivers: payload.extraDrivers,
          hasTaxInvoice: payload.hasTaxInvoice,
          taxInvNo: payload.taxInvNo || '',
          taxInvDate: payload.taxInvDate || '',
          valueOfGoods: payload.valueOfGoods || 0,
          extraTaxInvoices: payload.extraTaxInvoices,
          hasMultiEwayBill: payload.hasMultiEwayBill,
          ewayBillNo: payload.ewayBillNo || '',
          ewayBillDate: payload.ewayBillDate || '',
          ewayBillValidUpto: payload.ewayBillValidUpto || '',
          ewbExtensions: payload.ewbExtensions,
          extraEwayBills: payload.extraEwayBills,
          hasMultiKanta: payload.hasMultiKanta,
          kantaSlipNo: payload.kantaSlipNo || '',
          kantaLoadedWt: payload.kantaLoadedWt || 0,
          kantaUnloadedWt: payload.kantaUnloadedWt || 0,
          kantaShortageWt: payload.kantaShortageWt || 0,
          kantaSlips: payload.kantaSlips,
          fromCity: payload.fromCity || '',
          toCity: payload.toCity || '',
          weightMt: payload.chargedWeight || payload.nettWeight || 0,
          hasMultiAdvance: hasMultiAdvance || cappedAdvs.length > 1,
          advances: cappedAdvs,
          hireAmount: effectiveHire,
          advancePaid: totalAdvPaid,
          extraAdvanceAmt: extraAdvNum,
          ...(lhExtraAdvanceDate ? { advExDate: lhExtraAdvanceDate } : {}),
          loadingCharge: lhLoadNum,
          unloadingCharge: lhUnloadNum,
          parkingCharge: lhParkNum,
          shortageCharge: lhShortNum,
          detentionDays: Math.max(0, Number(lhDetnDays) || 0),
          detentionCharge: lhDetNum,
          tdsAmount: lhTdsNum,
          payTdsAmt: lhTdsNum,
          ...(lhChallanNo.trim() ? { receiptChallanNo: lhChallanNo.trim() } : {}),
          ...(lhChallanDate ? { receiptChallanDate: lhChallanDate } : {}),
          ...(lhUnloadingDate ? { unloadingDate: lhUnloadingDate } : {}),
          ...(lhRemarks.trim() ? { remarks: lhRemarks.trim() } : {}),
          balancePayable: balPayable,
          paymentDueAmt: balPayable,
          podReceived: existingLh?.podReceived ?? false,
          balancePaid: existingLh?.balancePaid ?? false,
          ...(existingLh?.podReceiveDate ? { podReceiveDate: existingLh.podReceiveDate } : {}),
          ...(existingLh?.podFileName ? { podFileName: existingLh.podFileName } : {}),
          branchCode: activeBranchCode,
          createdByStaff: activeStaffCode,
          ownerUid,
        };
        await upsertDocument('lorry_hires', lhId, lhPayload, !editingHireId);
      }

      playVerifiedBeep();

      if (onAutoUploadPdfToDrive) {
        try {
          const pdf = await generateLR3CopyPDF({ id, ...payload }, company);
          void onAutoUploadPdfToDrive(pdf, 'LR_Copy');
        } catch {
          // Silent background upload fallback
        }
      }

      await logBranchActivity({
        action: editingId ? 'Updated LR / CN' : 'Created LR / CN',
        module: 'Consignment',
        docRefCode: finalCnNo,
        summary: `${consignorName.trim()} → ${(toCity || toDistrict).trim()} (Billed At: ${billedAtBranch} | Bill To: ${billingPartyName.trim()} · ${resolvedCreditDays}d) · ₹${formatINR(Number(totalFreight) || 0)}`,
        staffCode: activeStaffCode,
        staffName: activeStaffName,
        branchCode: activeBranchCode,
        ownerUid,
      });

      await deleteIdbObject('drc_draft_lr_ftl_v1');
      if (activeDraftTabId) {
        setDraftTabs((prev) => {
          const next = prev.filter((t) => t.tabId !== activeDraftTabId);
          void saveIsolatedBiltyDraftTabs(next);
          return next;
        });
        setActiveDraftTabId(null);
      }
      resetForm();
      if (printPdfYn === 'Y') {
        const pdf = await generateLR3CopyPDF({ id, ...payload }, company, lrOrientation, undefined, false);
        onPreviewPdf(pdf, 'LR Copy');
      }
      if (andSendToBilling) {
        onSendCnToInvoice({ id, ...payload });
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePrint4CopyCurrent = async () => {
    if (!validateMandatoryFields()) return;
    const tempCn: ConsignmentNote = {
      id: editingId || 'preview',
      ...buildPayload(),
    };
    const pdf = await generateLR3CopyPDF(tempCn, company, lrOrientation, undefined, false);
    onPreviewPdf(pdf, 'LR Copy');
  };

  // Isolated 100 Unsaved CN Tabs Snapshot & Recall Helpers (never touches BILTY.DBF/consignments until Save)
  const buildCurrentDraftSnapshot = (): Partial<BiltyDraftTabSnapshot> => ({
    cnNo,
    cnDate,
    billingPartyName,
    consignorName,
    consignorAddress,
    consignorGstin,
    consigneeName,
    consigneeAddress,
    consigneeGstin,
    truckNo,
    ownerName,
    brokerName,
    driverName,
    driverMobile,
    driverDlNo,
    driverDlExpiry,
    fromCity,
    toCity,
    packages,
    particulars,
    nettWeight,
    grossWeight,
    chargedWeight,
    rateMode,
    ratePerUnit,
    totalFreight,
    taxInvNo,
    taxInvDate,
    valueOfGoods,
    ewayBillNo,
    ewayBillDate,
    ewayBillValidUpto,
    remarks,
  });

  const applyDraftSnapshot = (snap: Partial<BiltyDraftTabSnapshot>, preserveCurrentSerial = false) => {
    setEditingId(null);
    setEditingBilled(false);
    if (!preserveCurrentSerial && snap.cnNo) {
      setCnNo(snap.cnNo);
      cnNoDirtyRef.current = true;
    }
    if (snap.cnDate) setCnDate(snap.cnDate);
    setBillingPartyName(snap.billingPartyName || '');
    setConsignorName(snap.consignorName || '');
    setConsignorAddress(snap.consignorAddress || '');
    setConsignorGstin(snap.consignorGstin || '');
    setConsigneeName(snap.consigneeName || '');
    setConsigneeAddress(snap.consigneeAddress || '');
    setConsigneeGstin(snap.consigneeGstin || '');
    setTruckNo(snap.truckNo || '');
    setOwnerName(snap.ownerName || '');
    setBrokerName(snap.brokerName || '');
    setDriverName(snap.driverName || '');
    setDriverMobile(snap.driverMobile || '');
    setDriverDlNo(snap.driverDlNo || '');
    setDriverDlExpiry(snap.driverDlExpiry || '');
    if (snap.fromCity) setFromCity(snap.fromCity);
    setToCity(snap.toCity || '');
    setPackages(snap.packages || '');
    setParticulars(snap.particulars || '');
    setNettWeight(snap.nettWeight || '0');
    setGrossWeight(snap.grossWeight || '0');
    setChargedWeight(snap.chargedWeight || '0');
    if (snap.rateMode) setRateMode(snap.rateMode);
    setRatePerUnit(snap.ratePerUnit || '');
    setTotalFreight(snap.totalFreight || '0');
    setTaxInvNo(snap.taxInvNo || '');
    setTaxInvDate(snap.taxInvDate || '');
    setValueOfGoods(snap.valueOfGoods || '0');
    setEwayBillNo(snap.ewayBillNo || '');
    setEwayBillDate(snap.ewayBillDate || '');
    setEwayBillValidUpto(snap.ewayBillValidUpto || '');
    setRemarks(snap.remarks || '');
  };

  useEffect(() => {
    let cancelled = false;
    void loadIsolatedBiltyDraftTabs().then((loaded) => {
      if (cancelled) return;
      draftTabsReadyRef.current = true;
      if (loaded.length > 0) {
        setDraftTabs(loaded);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const persistCurrentIntoActiveTab = (tabsList: BiltyUnsavedTab[]): BiltyUnsavedTab[] => {
    if (!activeDraftTabId) return tabsList;
    const snap = buildCurrentDraftSnapshot();
    return tabsList.map((t) =>
      t.tabId === activeDraftTabId
        ? {
            ...t,
            cnNoPreview: cnNo || t.cnNoPreview,
            partyPreview: billingPartyName || consignorName || '',
            truckPreview: truckNo || '',
            updatedAt: Date.now(),
            snapshot: snap,
          }
        : t
    );
  };

  const handleSelectDraftTab = (tabId: string) => {
    const synced = persistCurrentIntoActiveTab(draftTabs);
    const target = synced.find((t) => t.tabId === tabId);
    setDraftTabs(synced);
    void saveIsolatedBiltyDraftTabs(synced);
    if (target) {
      setActiveDraftTabId(target.tabId);
      applyDraftSnapshot(target.snapshot, false);
    }
  };

  const handleNewDraftTab = () => {
    if (draftTabs.length >= MAX_UNSAVED_CN_TABS) return;
    const synced = persistCurrentIntoActiveTab(draftTabs);
    const newId = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newIdx = synced.length + 1;
    const blankSnap: Partial<BiltyDraftTabSnapshot> = {
      cnNo: nextSequentialCnNo,
      cnDate: todayISO(),
      billingPartyName: '',
      consignorName: '',
      consignorAddress: '',
      consignorGstin: '',
      consigneeName: '',
      consigneeAddress: '',
      consigneeGstin: '',
      truckNo: '',
      ownerName: '',
      brokerName: '',
      driverName: '',
      driverMobile: '',
      driverDlNo: '',
      driverDlExpiry: '',
      fromCity: 'KOLKATA',
      toCity: '',
      packages: '',
      particulars: '',
      nettWeight: '0',
      grossWeight: '0',
      chargedWeight: '0',
      rateMode: 'Fixed Lorry Freight (Lump Sum)',
      ratePerUnit: '',
      totalFreight: '0',
      taxInvNo: '',
      taxInvDate: '',
      valueOfGoods: '0',
      ewayBillNo: '',
      ewayBillDate: '',
      ewayBillValidUpto: '',
      remarks: '',
    };
    const nextTab: BiltyUnsavedTab = {
      tabId: newId,
      tabLabel: `Draft ${newIdx}`,
      cnNoPreview: nextSequentialCnNo,
      partyPreview: '',
      truckPreview: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      snapshot: blankSnap,
    };
    const nextList = [...synced, nextTab];
    setDraftTabs(nextList);
    setActiveDraftTabId(newId);
    void saveIsolatedBiltyDraftTabs(nextList);
    resetForm();
  };

  const handleCloseDraftTab = (tabId: string) => {
    const nextList = draftTabs.filter((t) => t.tabId !== tabId);
    setDraftTabs(nextList);
    void saveIsolatedBiltyDraftTabs(nextList);
    if (activeDraftTabId === tabId) {
      const fallback = nextList[nextList.length - 1];
      if (fallback) {
        setActiveDraftTabId(fallback.tabId);
        applyDraftSnapshot(fallback.snapshot, false);
      } else {
        setActiveDraftTabId(null);
        resetForm();
      }
    }
  };

  const handleCopyCnFromF2 = (cn: ConsignmentNote, asNewTab: boolean) => {
    const snap: Partial<BiltyDraftTabSnapshot> = {
      cnNo: nextSequentialCnNo,
      cnDate: todayISO(),
      billingPartyName: cn.billingPartyName || cn.consignorName || '',
      consignorName: cn.consignorName || '',
      consignorAddress: cn.consignorAddress || '',
      consignorGstin: cn.consignorGstin || '',
      consigneeName: cn.consigneeName || '',
      consigneeAddress: cn.consigneeAddress || '',
      consigneeGstin: cn.consigneeGstin || '',
      truckNo: cn.truckNo || '',
      ownerName: cn.ownerName || '',
      brokerName: cn.brokerName || '',
      driverName: cn.driverName || '',
      driverMobile: cn.driverMobile || '',
      driverDlNo: cn.driverDlNo || '',
      driverDlExpiry: cn.driverDlExpiry || '',
      fromCity: cn.fromCity || 'KOLKATA',
      toCity: cn.toCity || '',
      packages: cn.packages || '',
      particulars: cn.particulars || '',
      nettWeight: String(cn.nettWeight || 0),
      grossWeight: String(cn.grossWeight || 0),
      chargedWeight: String(cn.chargedWeight || 0),
      rateMode: cn.rateMode || 'Fixed Lorry Freight (Lump Sum)',
      ratePerUnit: cn.ratePerUnit ? String(cn.ratePerUnit) : '',
      totalFreight: String(cn.totalFreight || 0),
      taxInvNo: '',
      taxInvDate: '',
      valueOfGoods: String(cn.valueOfGoods || 0),
      ewayBillNo: '',
      ewayBillDate: '',
      ewayBillValidUpto: '',
      remarks: cn.remarks || '',
    };
    if (asNewTab && draftTabs.length < MAX_UNSAVED_CN_TABS) {
      const synced = persistCurrentIntoActiveTab(draftTabs);
      const newId = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const nextTab: BiltyUnsavedTab = {
        tabId: newId,
        tabLabel: `Copy ${cn.cnNo}`,
        cnNoPreview: nextSequentialCnNo,
        partyPreview: snap.billingPartyName || snap.consignorName || '',
        truckPreview: snap.truckNo || '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        snapshot: snap,
      };
      const nextList = [...synced, nextTab];
      setDraftTabs(nextList);
      setActiveDraftTabId(newId);
      void saveIsolatedBiltyDraftTabs(nextList);
      applyDraftSnapshot(snap, false);
    } else {
      applyDraftSnapshot(snap, true);
    }
    setOcrStatus(`F2 Pop-Up Copied route & party details from ${cn.cnNo} (kept fresh CN serial).`);
  };

  const shortcutRefs = useRef({
    save: () => {},
    print: () => {},
    reset: () => {},
    newTab: () => {},
  });
  shortcutRefs.current = {
    save: () => {
      if (!readOnly && !saving) {
        void handleSave({ preventDefault: () => {} } as React.FormEvent, false);
      }
    },
    print: () => {
      void handlePrint4CopyCurrent();
    },
    reset: () => {
      setDirectCnSearch('');
      resetForm();
    },
    newTab: handleNewDraftTab,
  };

  useEffect(() => {
    const onSave = () => shortcutRefs.current.save();
    const onPrint = () => shortcutRefs.current.print();
    const onNew = () => shortcutRefs.current.reset();
    const onNewTab = () => shortcutRefs.current.newTab();
    const onF2 = () => setF2SearchOpen(true);
    const onEsc = () => {
      setF2SearchOpen(false);
      setMultiRowGridOpen(false);
    };
    window.addEventListener('drc:form-save', onSave);
    window.addEventListener('drc:form-print', onPrint);
    window.addEventListener('drc:form-new', onNew);
    window.addEventListener('drc:bilty-new-tab', onNewTab);
    window.addEventListener('drc:f2-search', onF2);
    window.addEventListener('drc:esc', onEsc);
    return () => {
      window.removeEventListener('drc:form-save', onSave);
      window.removeEventListener('drc:form-print', onPrint);
      window.removeEventListener('drc:form-new', onNew);
      window.removeEventListener('drc:bilty-new-tab', onNewTab);
      window.removeEventListener('drc:f2-search', onF2);
      window.removeEventListener('drc:esc', onEsc);
    };
  }, []);

  const handleShareCnPdf = useCallback(
    async (cn: ConsignmentNote, channel: 'whatsapp' | 'email') => {
      const targetParty = cn.billingPartyName || cn.consignorName || cn.consigneeName;
      const partyRec = parties.find(
        (p) => p.name.trim().toLowerCase() === (targetParty || '').trim().toLowerCase()
      );
      const pdf = await generateLR3CopyPDF(cn, company, lrOrientation);
      const res = await sharePdfDirect({
        pdf,
        channel,
        phone: partyRec?.phone,
        email: partyRec?.email,
        partyName: targetParty,
        docNo: cn.cnNo,
        docLabel: 'LR',
        company,
      });
      setShareStatusMsg(res.message);
    },
    [parties, company]
  );

  const cnColumns = useMemo<Array<TableColumn<ConsignmentNote>>>(
    () => [
      {
        key: 'cnNo',
        header: 'C/N No',
        cellClassName: 'font-mono-num font-bold text-blue-800 whitespace-nowrap',
        render: (cn) => (
          <div>
            <span>{cn.cnNo}</span>
            {cn.division === 'LOGISTICS' && (
              <span className="ml-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px]">
                LOGISTICS
              </span>
            )}
            {cn.branchCode && (
              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">
                {cn.branchCode}
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'cnDate',
        header: 'Date',
        cellClassName: 'font-mono-num whitespace-nowrap',
        render: (cn) => formatDateDDMMYYYY(cn.cnDate),
      },
      {
        key: 'consignorName',
        header: 'Consignor',
        cellClassName: 'font-medium',
        render: (cn) => cn.consignorName,
      },
      {
        key: 'route',
        header: 'Route',
        cellClassName: 'whitespace-nowrap',
        render: (cn) => `${cn.fromCity} → ${cn.toCity}`,
      },
      {
        key: 'truckNo',
        header: 'Truck No',
        cellClassName: 'font-mono-num font-semibold whitespace-nowrap',
        render: (cn) => (
          <span>
            {cn.truckNo}
            {cn.extraVehicles && cn.extraVehicles.length > 0 && (
              <span className="ml-1 px-1 py-0.2 rounded bg-blue-50 text-blue-700 text-[10px]">
                +{cn.extraVehicles.length}
              </span>
            )}
          </span>
        ),
      },
      {
        key: 'totalFreight',
        header: 'Wt / Freight (₹)',
        align: 'right',
        cellClassName: 'font-mono-num font-bold',
        render: (cn) => (
          <div>
            <div>₹ {formatINR(cn.totalFreight)}</div>
            <div className="text-[10px] font-normal text-slate-500">
              {Number(cn.nettWeight || 0)}/{Number(cn.chargedWeight || 0)} · {cn.packages || 0} {cn.packageMode || 'PKG'}
              {Number(cn.loadingCharge || 0) > 0 ? ` · Ham ₹${formatINR(cn.loadingCharge || 0)}` : ''}
            </div>
          </div>
        ),
      },
      {
        key: 'billed',
        header: 'Pending Stage & EWB',
        cellClassName: 'whitespace-nowrap',
        render: (cn) => {
          const effectiveMainValid = resolveEffectiveEwbValidUpto(
            cn.ewayBillValidUpto,
            cn.ewbExtensions
          );
          const allEwbStates = [
            effectiveMainValid,
            ...(cn.extraEwayBills || []).map((e) => e.validUpto),
          ]
            .map((dt) => getEwayBillExpiryState(dt))
            .filter((st) => st.status === 'expired' || st.status === 'expiringSoon');
          const ewbSt =
            allEwbStates.find((s) => s.status === 'expired') ||
            allEwbStates[0] ||
            getEwayBillExpiryState(effectiveMainValid);
          const cnKey = normalizeDocNoKey(cn.cnNo);
          const isPendChallan = pendingSets.challanIds.has(cn.id);
          const isPendPod = cnKey ? pendingSets.podCnKeys.has(cnKey) : false;
          const isPendBill = pendingSets.billingIds.has(cn.id);
          return (
            <div className="flex flex-wrap items-center gap-1">
              {cn.billed ? (
                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                  Billed
                </span>
              ) : isPendChallan ? (
                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                  Pending Challan
                </span>
              ) : isPendPod ? (
                <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-bold">
                  Pending POD
                </span>
              ) : isPendBill ? (
                <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                  POD Recd · Bill Due
                </span>
              ) : (
                <span className="font-semibold text-orange-700 text-[11px]">Unbilled</span>
              )}
              {(ewbSt.status === 'expired' || ewbSt.status === 'expiringSoon') && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${
                    ewbSt.status === 'expired'
                      ? 'bg-red-600 text-white'
                      : 'bg-amber-400 text-slate-950'
                  }`}
                >
                  {ewbSt.label}
                </span>
              )}
              {cn.ewayBillNo && (
                <button
                  type="button"
                  onClick={() => downloadNicPartBJson(cn, company)}
                  className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-slate-800 text-[10px] font-bold cursor-pointer"
                  title="Download NIC Part-B Vehicle Update JSON"
                >
                  Part-B
                </button>
              )}
            </div>
          );
        },
      },
      {
        key: 'actions',
        header: 'Actions',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1.5',
        render: (cn) => {
          const staffLocked = !isMasterAdmin && cn.billed;
          return (
            <>
              <button
                type="button"
                onClick={async () => {
                  const pdf = await generateLR3CopyPDF(cn, company, lrOrientation, undefined, false, 5);
                  onPreviewPdf(pdf, 'LR Copy');
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 font-semibold cursor-pointer"
                title="Print Simultaneous 5-Copy LR (1. Consignor, 2. Consignee, 3. Lorry/Driver, 4. Transporter/Office, 5. POD/Extra)"
              >
                <Printer className="w-3 h-3" />
                5-Copy
              </button>
              <button
                type="button"
                onClick={() => void handleShareCnPdf(cn, 'whatsapp')}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                title="Share Real LR PDF on WhatsApp"
              >
                <MessageSquare className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => void handleShareCnPdf(cn, 'email')}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
                title="Share Real LR PDF via Email"
              >
                <Mail className="w-3 h-3" />
              </button>
                <button
                type="button"
                onClick={() => onSendCnToInvoice(cn)}
                disabled={readOnly}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold cursor-pointer disabled:opacity-40"
                title="Auto-paste into Tax Invoice"
              >
                <FilePlus2 className="w-3 h-3" />
                Bill
              </button>
              {staffLocked || readOnly ? (
                <span
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-500 text-[10px] font-bold"
                  title={readOnly ? 'View-Only Access' : 'Billed LRs are locked for non-admin staff'}
                >
                  <Lock className="w-3 h-3" />
                  {readOnly ? 'View Only' : 'Locked'}
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleLoadForEdit(cn)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold cursor-pointer"
                    title="Rectify / Edit LR"
                  >
                    <Edit3 className="w-3 h-3" />
                    Rectify
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onShowConfirm({
                        title: `Delete Consignment ${cn.cnNo}?`,
                        description: cn.billed
                          ? `WARNING: LR ${cn.cnNo} (${cn.consignorName}) is linked to Invoice ${cn.taxInvNo || cn.invoiceId || 'Yes'}. Delete or unbill the invoice first before deleting, or confirm permanent removal?`
                          : `Delete LR ${cn.cnNo} (${cn.consignorName}) permanently?`,
                        confirmLabel: 'Delete LR',
                        variant: 'danger',
                        onConfirm: () => removeDocument('consignments', cn.id),
                      });
                    }}
                    className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
                    title="Delete"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </>
          );
        },
      },
    ],
    [company, isMasterAdmin, readOnly, onPreviewPdf, onSendCnToInvoice, onShowConfirm, handleShareCnPdf]
  );

  return (
    <div className="space-y-4 drc-sheet-bilty rounded-xl p-2 sm:p-3">
      {/* Hidden File & Rear-Camera Inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          handleOCRFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          handleOCRFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* One-Tap Device Scanner + Ctrl+V Paste Banner */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ScanLine className="w-4 h-4 text-blue-700 shrink-0" />
            <span>One-Tap Device Scanner &amp; Smart OCR Auto-Fill (100% Editable)</span>
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Tap <strong>Scan Bill / Document</strong> (opens rear camera on Mobile, File / HP Ink Tank
            315 scanner on Windows PC), or press <kbd className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 font-mono-num text-[10px]">Ctrl + V</kbd> to
            paste any clipped document image and auto-fill Party, Date, Goods, Weight, Inv/Challan &amp; Freight.
          </p>
          {ocrStatus && (
            <p className="text-xs text-emerald-700 font-semibold mt-1.5 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{ocrStatus}</span>
            </p>
          )}
          {usbStatus && (
            <p className="text-xs text-blue-800 font-semibold mt-1.5 flex items-center gap-1.5">
              <Usb className="w-3.5 h-3.5 shrink-0" />
              <span>{usbStatus}</span>
            </p>
          )}
          {shareStatusMsg && (
            <p className="text-xs text-emerald-800 font-semibold mt-1.5 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{shareStatusMsg}</span>
            </p>
          )}
          {ocrError && <p className="text-xs text-red-600 font-semibold mt-1.5">{ocrError}</p>}
          {ocrMissingFields.length > 0 && (
            <div className="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-300 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                OCR Alert — Verify or Enter Unreadable/Missing Fields:{' '}
                <span className="underline">{ocrMissingFields.join(', ')}</span>
              </span>
              <button
                type="button"
                onClick={() => setOcrMissingFields([])}
                className="px-2 py-0.5 rounded bg-white border border-red-300 text-[10px] font-bold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
          {ocrFyMismatch && (
            <div className="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                Scanned date ({formatDateDDMMYYYY(ocrFyMismatch.detectedDate)}) belongs to{' '}
                <strong>{ocrFyMismatch.detectedFy}</strong> (currently viewing {activeFy}).
              </span>
              <button
                type="button"
                onClick={() => {
                  onSwitchFy(ocrFyMismatch.detectedFy);
                  setOcrFyMismatch(null);
                }}
                className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                Switch to {ocrFyMismatch.detectedFy}
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={readOnly}
            onClick={handleOpenLiveCamera}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Camera className="w-4 h-4" />
            <span>Live Camera Scan</span>
          </button>
          <button
            type="button"
            disabled={readOnly}
            onClick={handleAutoUsbScannerProbe}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0D47A1] hover:bg-[#0A3882] text-white text-xs font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Usb className="w-4 h-4" />
            <span>Auto USB Printer/Scanner</span>
          </button>
          <button
            type="button"
            disabled={readOnly}
            onClick={handleOneTapScanClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-900 text-xs font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Upload className="w-4 h-4 text-blue-700" />
            <span>Upload / Ctrl+V</span>
          </button>
        </div>
      </div>

      {readOnly && (
        <div className="px-4 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>VIEW-ONLY ACCESS: You can search and Print/Download 5-Copy LR PDFs, while Create/Edit/Delete are restricted by Admin.</span>
        </div>
      )}

      {/* FoxPro 100 Unsaved CN Tabs Bar + F2 Pop-Up Search + Multi-Row Grid */}
      <FoxProBiltyTabsBar
        tabs={draftTabs}
        activeTabId={activeDraftTabId}
        onSelectTab={handleSelectDraftTab}
        onNewTab={handleNewDraftTab}
        onCloseTab={handleCloseDraftTab}
        onOpenF2Popup={() => setF2SearchOpen(true)}
        onToggleMultiRowGrid={() => setMultiRowGridOpen((v) => !v)}
        multiRowGridOpen={multiRowGridOpen}
      />

      <FoxProMultiRowGridModal
        open={multiRowGridOpen}
        onClose={() => setMultiRowGridOpen(false)}
        consignments={consignments}
        onLoadCnToForm={(cn) => {
          handleLoadForEdit(cn);
          setMultiRowGridOpen(false);
        }}
      />

      {/* Consignment Note Form */}
      <form
        onSubmit={handleSave}
        className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden"
      >
        <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-bold">
            {editingId
              ? `Editing Consignment Note: ${cnNo} (${activeFy})`
              : `New Consignment Note (Branch: ${activeBranchCode} · ${activeFy})`}
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            <ExpiryAlertBadge
              vehicles={vehicles}
              drivers={drivers}
              consignments={consignments}
              lorryHires={lorryHires}
              filterTruckNo={truckNo.trim() || undefined}
              filterDriverName={driverName.trim() || undefined}
              draftVehicle={{
                truckNo,
                driverName,
                driverDlNo,
                driverDlExpiry,
                cnNo,
                ewayBillNo,
                ewayBillValidUpto,
                ewbExtensions,
              }}
              scopeLabel={truckNo.trim() ? truckNo.trim().toUpperCase() : 'LR / Fleet'}
              compact
            />
            <div className="w-40">
              <SearchableSelect
                ariaLabel="Division Selector"
                value={division}
                onChange={(val) => setDivision(val === 'LOGISTICS' ? 'LOGISTICS' : 'FTL')}
                options={[
                  { value: 'FTL', label: 'FTL Division' },
                  { value: 'LOGISTICS', label: 'LOGISTICS Division' },
                ]}
                buttonClassName="py-1 text-[#0D47A1] font-extrabold"
              />
            </div>
            {!editingId && (
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAtomicCn}
                  onChange={(e) => setAutoAtomicCn(e.target.checked)}
                />
                Auto Atomic CN Serial
              </label>
            )}
            <button
              type="button"
              disabled={readOnly}
              onClick={handleOneTapScanClick}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <ScanLine className="w-3.5 h-3.5" />
              Scan Bill / Document
            </button>
            <button
              type="button"
              onClick={handlePrint4CopyCurrent}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              title="Preview Simultaneous 5-Copy LR PDF"
            >
              <Printer className="w-3.5 h-3.5" />
              Preview 5-Copy LR
            </button>
          </div>
        </div>

        {/* Direct CN No Auto-Load & Clear / Skip Bar */}
        <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-[#0D47A1]">Find / Auto-Load C/N No:</span>
            <input
              type="text"
              value={directCnSearch}
              onChange={(e) => setDirectCnSearch(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleFoxProCnRecall(directCnSearch, 'bar');
                }
              }}
              placeholder="Enter or scan C/N barcode (e.g. KOL-147/26-27)"
              className="px-2.5 py-1 rounded border border-slate-300 bg-white font-mono-num text-xs w-56"
            />
            <button
              type="button"
              onClick={() => void handleFoxProCnRecall(directCnSearch, 'bar')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-900 text-white font-bold cursor-pointer"
            >
              <Search className="w-3 h-3" />
              Load CN
            </button>
            <button
              type="button"
              onClick={() => setLrBarcodeModalOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
              title="Scan LR 1D Barcode or QR to auto-load existing Consignment Note"
            >
              <QrCode className="w-3 h-3" />
              Scan LR Barcode
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                savedRegisterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-bold cursor-pointer"
            >
              <Edit3 className="w-3 h-3 text-amber-700" />
              Saved List / Rectify ({filteredCNs.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setDirectCnSearch('');
                resetForm();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 font-bold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Clear / Skip
            </button>
          </div>
        </div>

        {/* Mandatory Billing Party & Payment Credit Days Validation Lock Bar */}
        {validationError && (
          <div className="mx-4 mt-3 p-2.5 rounded-lg bg-red-50 border border-red-300 text-red-800 text-xs font-bold flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
            <span>{validationError}</span>
          </div>
        )}

        <div className="p-2">
          <FoxProBiltyFormBody
            ownerUid={ownerUid}
            company={company}
            editingId={editingId}
            readOnly={readOnly}
            autoAtomicCn={autoAtomicCn}
            lastSavedCnNo={lastSavedCnNo}
            cnNo={cnNo}
            onChangeCnNo={(val) => {
              cnNoDirtyRef.current = true;
              setAutoAtomicCn(false);
              setCnNo(val);
            }}
            onRecallCn={(q, tr) => void handleFoxProCnRecall(q, tr)}
            refCnNo={refCnNo}
            setRefCnNo={setRefCnNo}
            cnDate={cnDate}
            setCnDate={setCnDate}
            fromCity={fromCity}
            setFromCity={setFromCity}
            toCity={toCity}
            setToCity={setToCity}
            billedAtBranch={billedAtBranch}
            setBilledAtBranch={setBilledAtBranch}
            branchDropdownOptions={branchDropdownOptions}
            transportMode={transportMode}
            setTransportMode={setTransportMode}
            bookingBasis={bookingBasis}
            setBookingBasis={setBookingBasis}
            billingPartyName={billingPartyName}
            onSelectBillingParty={(val) => {
              setBillingPartyName(val);
              const matches = billingCustomerParties.filter(
                (p) => p.name.trim().toLowerCase() === val.trim().toLowerCase()
              );
              setSelectedBillingPartyId(matches.length === 1 ? matches[0].id : "");
              if (val.trim()) setValidationError(null);
            }}
            billingCustomerParties={billingCustomerParties}
            onAddBillingPartyOption={handleAddBillingPartyOption}
            creditDaysOption={creditDaysOption}
            setCreditDaysOption={(v) => {
              setCreditDaysOption(v);
              if (v) setValidationError(null);
            }}
            customCreditDays={customCreditDays}
            setCustomCreditDays={(v) => {
              setCustomCreditDays(v);
              if (Number(v) > 0) setValidationError(null);
            }}
            creditDayPresets={creditDayPresets}
            resolvedCreditDays={resolvedCreditDays}
            applyRouteSmartAutoFill={applyRouteSmartAutoFill}
            ewayBillNo={ewayBillNo}
            setEwayBillNo={setEwayBillNo}
            ewayBillDate={ewayBillDate}
            setEwayBillDate={setEwayBillDate}
            ewayBillValidUpto={ewayBillValidUpto}
            setEwayBillValidUpto={setEwayBillValidUpto}
            hasVehicleNo={hasVehicleNo}
            setHasVehicleNo={setHasVehicleNo}
            originGstNo={originGstNo}
            setOriginGstNo={setOriginGstNo}
            primaryHsn={primaryHsn}
            setPrimaryHsn={setPrimaryHsn}
            billingGstNo={billingGstNo}
            setBillingGstNo={setBillingGstNo}
            hasMultiEwayBill={hasMultiEwayBill}
            setHasMultiEwayBill={setHasMultiEwayBill}
            extraEwayBills={extraEwayBills}
            setExtraEwayBills={setExtraEwayBills}
            ewbExtensions={ewbExtensions}
            setEwbExtensions={setEwbExtensions}
            ewayPlace={ewayPlace}
            setEwayPlace={setEwayPlace}
            ewayPinCode={ewayPinCode}
            setEwayPinCode={setEwayPinCode}
            ewbTrackerMsg={ewbTrackerMsg}
            onOpenEwbQrModal={() => setEwbQrModalOpen(true)}
            truckNo={truckNo}
            onSelectVehicle={handleSelectVehicle}
            vehicles={vehicles}
            driverName={driverName}
            onSelectDriver={handleSelectDriver}
            strictDrivers={strictDrivers}
            drivers={drivers}
            hasMultiVehicle={hasMultiVehicle}
            setHasMultiVehicle={setHasMultiVehicle}
            multiVehicleRows={multiVehicleRows}
            setMultiVehicleRows={setMultiVehicleRows}
            setExtraVehicles={setExtraVehicles}
            deliverAt={deliverAt}
            setDeliverAt={setDeliverAt}
            deliveryOffice={deliveryOffice}
            setDeliveryOffice={setDeliveryOffice}
            deliveryPlaceOptions={deliveryPlaceOptions}
            consignorName={consignorName}
            onSelectConsignor={handleSelectConsignor}
            consignorParties={consignorParties}
            consignorAddress={consignorAddress}
            setConsignorAddress={setConsignorAddress}
            consignorGstin={consignorGstin}
            setConsignorGstin={setConsignorGstin}
            consignorHsn={consignorHsn}
            setConsignorHsn={setConsignorHsn}
            consignorPinCode={consignorPinCode}
            setConsignorPinCode={setConsignorPinCode}
            consignorCountry={consignorCountry}
            setConsignorCountry={setConsignorCountry}
            consigneeName={consigneeName}
            onSelectConsignee={handleSelectConsignee}
            consigneeParties={consigneeParties}
            consigneeAddress={consigneeAddress}
            setConsigneeAddress={setConsigneeAddress}
            consigneeGstin={consigneeGstin}
            setConsigneeGstin={setConsigneeGstin}
            consigneeHsn={consigneeHsn}
            setConsigneeHsn={setConsigneeHsn}
            consigneePinCode={consigneePinCode}
            setConsigneePinCode={setConsigneePinCode}
            consigneeCountry={consigneeCountry}
            setConsigneeCountry={setConsigneeCountry}
            stockTransfer={stockTransfer}
            setStockTransfer={setStockTransfer}
            remarks={remarks}
            setRemarks={setRemarks}
            freightMode={freightMode}
            setFreightMode={setFreightMode}
            setPaidAmount={setPaidAmount}
            setToPayAmount={setToPayAmount}
            paidAmount={paidAmount}
            billToPartyFlag={billToPartyFlag}
            setBillToPartyFlag={setBillToPartyFlag}
            pkgDetails={pkgDetails}
            setPkgDetails={setPkgDetails}
            isChallanAttached={isChallanAttached}
            setIsChallanAttached={setIsChallanAttached}
            hasTaxInvoice={hasTaxInvoice}
            setHasTaxInvoice={setHasTaxInvoice}
            packages={packages}
            setPackages={setPackages}
            packageMode={packageMode}
            setPackageMode={setPackageMode}
            packageModeOptions={packageModeOptions}
            particulars={particulars}
            setParticulars={setParticulars}
            goodsOptions={goodsOptions}
            multiGoodsItems={multiGoodsItems}
            setMultiGoodsItems={setMultiGoodsItems}
            taxInvNo={taxInvNo}
            setTaxInvNo={setTaxInvNo}
            taxInvDate={taxInvDate}
            setTaxInvDate={setTaxInvDate}
            hasMultiTaxInv={hasMultiTaxInv}
            setHasMultiTaxInv={setHasMultiTaxInv}
            extraTaxInvoices={extraTaxInvoices}
            setExtraTaxInvoices={setExtraTaxInvoices}
            nettWeight={nettWeight}
            setNettWeight={setNettWeight}
            grossWeight={grossWeight}
            setGrossWeight={setGrossWeight}
            chargedWeight={chargedWeight}
            setChargedWeight={setChargedWeight}
            ratePerUnit={ratePerUnit}
            setRatePerUnit={setRatePerUnit}
            rateMode={rateMode}
            setRateMode={setRateMode}
            rateModeOptions={rateModeOptions}
            otherCharge={otherCharge}
            setOtherCharge={setOtherCharge}
            totalFreight={totalFreight}
            setTotalFreight={setTotalFreight}
            totalFreightInputRef={totalFreightInputRef}
            highlightFreightWarning={highlightFreightWarning}
            setHighlightFreightWarning={setHighlightFreightWarning}
            loadingCharge={loadingCharge}
            setLoadingCharge={setLoadingCharge}
            unloadingCharge={unloadingCharge}
            setUnloadingCharge={setUnloadingCharge}
            returnLorryCharge={returnLorryCharge}
            sttCharge={sttCharge}
            setSttCharge={setSttCharge}
            recomputeTotalFreight={recomputeTotalFreight}
            deliveryModeCode={deliveryModeCode}
            setDeliveryModeCode={setDeliveryModeCode}
            setDeliveryType={setDeliveryType}
            gstPaidByCode={gstPaidByCode}
            setGstPaidByCode={setGstPaidByCode}
            setGstPaidBy={setGstPaidBy}
            brokerName={brokerName}
            onSelectBroker={(val) => {
              setBrokerName(val);
              const matches = brokerMasterParties.filter(
                (p) => p.name.trim().toLowerCase() === val.trim().toLowerCase()
              );
              setSelectedBrokerId(matches.length === 1 ? matches[0].id : "");
            }}
            brokerMasterParties={brokerMasterParties}
            valueOfGoods={valueOfGoods}
            setValueOfGoods={setValueOfGoods}
            insuranceCo={insuranceCo}
            setInsuranceCo={setInsuranceCo}
            insurancePolicyNo={insurancePolicyNo}
            setInsurancePolicyNo={setInsurancePolicyNo}
            insurancePolicyDate={insurancePolicyDate}
            setInsurancePolicyDate={setInsurancePolicyDate}
            insuranceAmount={insuranceAmount}
            setInsuranceAmount={setInsuranceAmount}
            riskTakenBy={riskTakenBy}
            setRiskTakenBy={setRiskTakenBy}
            billAdjustmentDetails={billAdjustmentDetails}
            setBillAdjustmentDetails={setBillAdjustmentDetails}
            addlDetailsEnabled={addlDetailsEnabled}
            setAddlDetailsEnabled={setAddlDetailsEnabled}
            bSaveCnYn={bSaveCnYn}
            setBSaveCnYn={setBSaveCnYn}
            printPdfYn={printPdfYn}
            setPrintPdfYn={setPrintPdfYn}
            fromState={fromState}
            setFromState={setFromState}
            originGstStateCode={originGstStateCode}
            setOriginGstStateCode={setOriginGstStateCode}
            fromDistrict={fromDistrict}
            setFromDistrict={setFromDistrict}
            fromDistrictOptions={fromDistrictOptions}
            fromPinCode={fromPinCode}
            setFromPinCode={setFromPinCode}
            fromCountry={fromCountry}
            setFromCountry={setFromCountry}
            toState={toState}
            setToState={setToState}
            destGstStateCode={destGstStateCode}
            setDestGstStateCode={setDestGstStateCode}
            toDistrict={toDistrict}
            setToDistrict={setToDistrict}
            toDistrictOptions={toDistrictOptions}
            toPinCode={toPinCode}
            setToPinCode={setToPinCode}
            toCountry={toCountry}
            setToCountry={setToCountry}
            stateOptions={stateOptions}
            ownerName={ownerName}
            onSelectOwner={(val) => {
              setOwnerName(val);
              const matches = ownerAndBrokerParties.filter(
                (p) => p.name.trim().toLowerCase() === val.trim().toLowerCase()
              );
              setSelectedOwnerId(matches.length === 1 ? matches[0].id : "");
            }}
            ownerAndBrokerParties={ownerAndBrokerParties}
            ownerMode={ownerMode}
            setOwnerMode={setOwnerMode}
            additionalOwners={additionalOwners}
            setAdditionalOwners={setAdditionalOwners}
            ownerTdsPct={ownerTdsPct}
            brokerMode={brokerMode}
            setBrokerMode={setBrokerMode}
            additionalBrokers={additionalBrokers}
            setAdditionalBrokers={setAdditionalBrokers}
            brokerTdsPct={brokerTdsPct}
            driverDlNo={driverDlNo}
            setDriverDlNo={setDriverDlNo}
            driverDlExpiry={driverDlExpiry}
            setDriverDlExpiry={setDriverDlExpiry}
            driverMobile={driverMobile}
            setDriverMobile={setDriverMobile}
            driverAadhaarNo={driverAadhaarNo}
            setDriverAadhaarNo={setDriverAadhaarNo}
            driverMode={driverMode}
            setDriverMode={setDriverMode}
            driverTdsPct={driverTdsPct}
            hasMultiDriver={hasMultiDriver}
            setHasMultiDriver={setHasMultiDriver}
            extraDrivers={extraDrivers}
            setExtraDrivers={setExtraDrivers}
            hasMultiWeight={hasMultiWeight}
            setHasMultiWeight={setHasMultiWeight}
            multiWeights={multiWeights}
            setMultiWeights={setMultiWeights}
            hasMultiInsurance={hasMultiInsurance}
            setHasMultiInsurance={setHasMultiInsurance}
            extraInsurances={extraInsurances}
            setExtraInsurances={setExtraInsurances}
            hasMultiKanta={hasMultiKanta}
            setHasMultiKanta={setHasMultiKanta}
            kantaSlipNo={kantaSlipNo}
            setKantaSlipNo={setKantaSlipNo}
            kantaLoadedWt={kantaLoadedWt}
            setKantaLoadedWt={setKantaLoadedWt}
            kantaUnloadedWt={kantaUnloadedWt}
            setKantaUnloadedWt={setKantaUnloadedWt}
            kantaSlips={kantaSlips}
            setKantaSlips={setKantaSlips}
            lhChallanDate={lhChallanDate}
            setLhChallanDate={setLhChallanDate}
            lhChallanNo={lhChallanNo}
            setLhChallanNo={setLhChallanNo}
            lhDetnFrom={lhDetnFrom}
            setLhDetnFrom={setLhDetnFrom}
            lhDetnTo={lhDetnTo}
            setLhDetnTo={setLhDetnTo}
            lhDetnDays={lhDetnDays}
            setLhDetnDays={setLhDetnDays}
            lhDetnPerDay={lhDetnPerDay}
            setLhDetnPerDay={setLhDetnPerDay}
            lhDetnTotal={lhDetnTotal}
            setLhDetnTotal={setLhDetnTotal}
            lhWeight={lhWeight}
            setLhWeight={setLhWeight}
            lhRate={lhRate}
            setLhRate={setLhRate}
            cnHireGross={cnHireGross}
            setCnHireGross={setCnHireGross}
            lhLoading={lhLoading}
            setLhLoading={setLhLoading}
            lhUnloadingDate={lhUnloadingDate}
            setLhUnloadingDate={setLhUnloadingDate}
            lhUnloadingAmt={lhUnloadingAmt}
            setLhUnloadingAmt={setLhUnloadingAmt}
            lhKantaParking={lhKantaParking}
            setLhKantaParking={setLhKantaParking}
            lhShortage={lhShortage}
            setLhShortage={setLhShortage}
            lhDetention={lhDetention}
            setLhDetention={setLhDetention}
            hireAdvances={hireAdvances}
            setHireAdvances={setHireAdvances}
            hasMultiAdvance={hasMultiAdvance}
            setHasMultiAdvance={setHasMultiAdvance}
            lhRctChlnDt={lhRctChlnDt}
            setLhRctChlnDt={setLhRctChlnDt}
            lhTds={lhTds}
            setLhTds={setLhTds}
            lhBalancePaid={lhBalancePaid}
            setLhBalancePaid={setLhBalancePaid}
            lhExtraAdvance={lhExtraAdvance}
            setLhExtraAdvance={setLhExtraAdvance}
            lhExtraAdvanceDate={lhExtraAdvanceDate}
            setLhExtraAdvanceDate={setLhExtraAdvanceDate}
            lhRateMode={lhRateMode}
            setLhRateMode={setLhRateMode}
            lhDescr={lhDescr}
            setLhDescr={setLhDescr}
            lhTotExtra={lhTotExtra}
            setLhTotExtra={setLhTotExtra}
            lhRemarks={lhRemarks}
            setLhRemarks={setLhRemarks}
            paymentModeOptions={paymentModeOptions}
            staffRupees={staffRupees}
            setStaffRupees={setStaffRupees}
            staffChallanAmt={staffChallanAmt}
            setStaffChallanAmt={setStaffChallanAmt}
            staffTravelling={staffTravelling}
            setStaffTravelling={setStaffTravelling}
            staffMisc={staffMisc}
            setStaffMisc={setStaffMisc}
            staffWheels={staffWheels}
            setStaffWheels={setStaffWheels}
            staffNameField={staffNameField}
            setStaffNameField={setStaffNameField}
            staffAdvAmt={staffAdvAmt}
            setStaffAdvAmt={setStaffAdvAmt}
            staffAdvDate={staffAdvDate}
            setStaffAdvDate={setStaffAdvDate}
            staffPaidAmt={staffPaidAmt}
            setStaffPaidAmt={setStaffPaidAmt}
            staffPaidDate={staffPaidDate}
            setStaffPaidDate={setStaffPaidDate}
            staffBalAmt={staffBalAmt}
            setStaffBalAmt={setStaffBalAmt}
            staffBalDate={staffBalDate}
            setStaffBalDate={setStaffBalDate}
            bpInsrChrgs={bpInsrChrgs}
            setBpInsrChrgs={setBpInsrChrgs}
            bpCollChrgs={bpCollChrgs}
            setBpCollChrgs={setBpCollChrgs}
            bpSurcharge={bpSurcharge}
            setBpSurcharge={setBpSurcharge}
            bpDetention={bpDetention}
            setBpDetention={setBpDetention}
            bpFumigation={bpFumigation}
            setBpFumigation={setBpFumigation}
            bpAdvanceAmt={bpAdvanceAmt}
            setBpAdvanceAmt={setBpAdvanceAmt}
            bpChequeDate={bpChequeDate}
            setBpChequeDate={setBpChequeDate}
            bpChequeNo={bpChequeNo}
            setBpChequeNo={setBpChequeNo}
            bpAdvExAmt={bpAdvExAmt}
            setBpAdvExAmt={setBpAdvExAmt}
            bpAdvExDate={bpAdvExDate}
            setBpAdvExDate={setBpAdvExDate}
            bpTdsAmt={bpTdsAmt}
            setBpTdsAmt={setBpTdsAmt}
            bpPaySlots={bpPaySlots}
            setBpPaySlots={setBpPaySlots}
            bMultiSelections={bMultiSelections}
            setBMulti={setBMulti}
            historicalOptions={historicalOptions}
            buildPayload={buildPayload}
          />
        </div>

        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
          <span className="text-[11px] font-semibold text-slate-600">
            {!billingPartyName.trim() || !resolvedCreditDays
              ? 'Select Billing Party & Payment Credit Days above to unlock Save & Billing.'
              : `Ready: Bill To "${billingPartyName}" (${resolvedCreditDays} Days Credit)`}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {editingId ? (
              <button
                type="button"
                onClick={resetForm}
                className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel Edit
              </button>
            ) : (
              filteredCNs.length > 0 && (
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => {
                    const target = filteredCNs.find((c) => isMasterAdmin || !c.billed);
                    if (target) handleLoadForEdit(target);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-300 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer disabled:opacity-40"
                  title="Reload latest editable Consignment Note for Rectification (keeps serial no intact)"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Rectify Last</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => {
                setDirectCnSearch('');
                resetForm();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-bold cursor-pointer"
              title="Clear form / skip to fresh CN entry"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear / Skip</span>
            </button>
            <button
              type="button"
              onClick={() =>
                savedRegisterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer"
              title="Jump to Saved Consignment Notes list to Rectify"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Saved List / Rectify</span>
            </button>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => setEwbQrModalOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold cursor-pointer disabled:opacity-50"
              title="Open Interactive Camera & QR Scan Studio"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span>Interactive Scan Studio</span>
            </button>
            <OrientationToggle value={lrOrientation} onChange={setLrOrientation} compact />
            <button
              type="button"
              onClick={async () => {
                const snap: ConsignmentNote = { id: editingId || 'preview', ...buildPayload() };
                const pdf = await generateLR3CopyPDF(snap, company, lrOrientation, undefined, true);
                onPreviewPdf(pdf, 'LR Copy');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold cursor-pointer"
              title="Preview 1-Page A4 LR Copy"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const snap: ConsignmentNote = { id: editingId || 'preview', ...buildPayload() };
                const pdf = await generateLR3CopyPDF(snap, company, lrOrientation, undefined, true);
                downloadPdfDirect(pdf);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs font-bold cursor-pointer"
              title="Download Low-KB 1-Page LR PDF (100-350 KB)"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Low-KB PDF (100-350 KB)</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const snap: ConsignmentNote = { id: editingId || 'preview', ...buildPayload() };
                const pdf = await generateLR3CopyPDF(snap, company, lrOrientation, undefined, true);
                printPdfDirect(pdf);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold cursor-pointer"
              title="Manual Print A4 LR Copy"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Manual Print</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!cnNo.trim() || !consignorName.trim()) {
                  setValidationError('Enter C/N No and Consignor Name before sharing LR PDF.');
                  return;
                }
                void handleShareCnPdf({ id: editingId || 'preview', ...buildPayload() }, 'whatsapp');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              title="Share Real LR PDF on WhatsApp"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>WhatsApp PDF</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!cnNo.trim() || !consignorName.trim()) {
                  setValidationError('Enter C/N No and Consignor Name before sharing LR PDF.');
                  return;
                }
                void handleShareCnPdf({ id: editingId || 'preview', ...buildPayload() }, 'email');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              title="Share Real LR PDF via Email"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Email PDF</span>
            </button>
            <button
              type="button"
              disabled={saving || readOnly}
              onClick={(e) => void handleSave(e, true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>Save &amp; Send to Bill</span>
            </button>
            <button
              type="submit"
              disabled={saving || readOnly}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Assigning Serial & Saving...' : editingId ? 'Update LR/CN' : 'Save LR/CN'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Saved Consignments Table (Paginated 50 rows/page) */}
      <div ref={savedRegisterRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold">
              Saved Consignment Notes ({filteredCNs.length} · {activeFy})
            </span>
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={() => setPendingFilter('all')}
                className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                  pendingFilter === 'all' ? 'bg-white text-[#0D47A1]' : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                All ({consignments.length})
              </button>
              <button
                type="button"
                onClick={() => setPendingFilter('pendingChallan')}
                className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                  pendingFilter === 'pendingChallan' ? 'bg-amber-400 text-slate-950' : 'bg-amber-500/30 text-amber-100 hover:bg-amber-500/50'
                }`}
              >
                Pending Challan ({pendingAlerts.pendingChallan.length})
              </button>
              <button
                type="button"
                onClick={() => setPendingFilter('pendingPod')}
                className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                  pendingFilter === 'pendingPod' ? 'bg-cyan-300 text-slate-950' : 'bg-cyan-500/30 text-cyan-100 hover:bg-cyan-500/50'
                }`}
              >
                Pending POD ({pendingAlerts.pendingPod.length})
              </button>
              <button
                type="button"
                onClick={() => setPendingFilter('pendingBilling')}
                className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                  pendingFilter === 'pendingBilling' ? 'bg-emerald-300 text-slate-950' : 'bg-emerald-500/30 text-emerald-100 hover:bg-emerald-500/50'
                }`}
              >
                Pending Billing ({pendingAlerts.pendingBilling.length})
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-blue-100" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search CN No, Party, Truck, EWB..."
              className="px-2.5 py-1 rounded bg-white text-slate-900 text-xs w-52 focus:outline-none"
            />
          </div>
        </div>

        <PaginatedDataTable
          data={filteredCNs}
          columns={cnColumns}
          getRowId={(cn) => cn.id}
          defaultPageSize={50}
          emptyMessage="No consignment notes found in this Financial Year. Scan a physical document or fill the form above."
        />
      </div>

      {/* Live In-App WebRTC Camera Capture Modal */}
      {liveCameraOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 no-print">
          <div className="w-full max-w-xl bg-white rounded-xl border border-slate-300 shadow-2xl overflow-hidden">
            <div className="bg-[#0D47A1] text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Camera className="w-4 h-4 text-amber-300" />
                <span>Live Camera LR / Document Scanner</span>
              </div>
              <button
                type="button"
                onClick={stopLiveCamera}
                className="p-1 rounded hover:bg-white/15 cursor-pointer"
                aria-label="Close Live Camera"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-slate-900">
              <video
                ref={liveVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full max-h-[60vh] rounded-lg object-contain bg-black"
              />
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-700 font-medium">
                Hold LR / Tax Invoice steady inside frame and capture to run smart OCR auto-fill.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={stopLiveCamera}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCaptureLiveFrame}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Capture &amp; OCR
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <CameraPodQrScannerModal
        open={ewbQrModalOpen}
        mode="both"
        title="Interactive Scan Studio — LR OCR, E-Way Bill QR & Camera Capture"
        onClose={() => setEwbQrModalOpen(false)}
        onCapturePodImage={(dataUrl, fileName) => {
          setScannedLrDataUrl(dataUrl);
          const file = dataUrlToFile(dataUrl, fileName || `lr-scan-${Date.now()}.jpg`);
          if (file) void handleOCRFile(file);
        }}
        onQrDecoded={(parsed: ParsedQrPayload) => {
          if (parsed.ewbNo) setEwayBillNo(parsed.ewbNo);
          if (parsed.ewbDate) setEwayBillDate(parsed.ewbDate);
          if (parsed.validUpto) setEwayBillValidUpto(parsed.validUpto);
          if (parsed.vehicleNo && !truckNo.trim()) {
            handleSelectVehicle(parsed.vehicleNo);
          }
          setEwbTrackerMsg(`QR Decoded: ${parsed.summary}`);
        }}
      />
      <CameraPodQrScannerModal
        open={lrBarcodeModalOpen}
        mode="qr"
        title="LR Barcode / QR Scanner — Instant C/N Lookup"
        onClose={() => setLrBarcodeModalOpen(false)}
        onQrDecoded={(parsed: ParsedQrPayload) => {
          const candidate = (parsed.docNo || parsed.raw || '').trim();
          if (!candidate) return;
          const q = candidate.toLowerCase();
          const normalizedDigits = q.replace(/[^a-z0-9]/g, '');
          const match =
            consignments.find(
              (c) =>
                (c.cnNo || '').trim().toLowerCase() === q ||
                (c.refCnNo || '').trim().toLowerCase() === q
            ) ||
            consignments.find(
              (c) =>
                (c.cnNo || '').toLowerCase().includes(q) ||
                (c.refCnNo || '').toLowerCase().includes(q) ||
                (normalizedDigits.length >= 3 &&
                  (c.cnNo || '').toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedDigits)
            );
          if (match) {
            handleLoadForEdit(match);
            setDirectCnSearch(match.cnNo);
            setValidationError(null);
            setShareStatusMsg(`Barcode Lookup Loaded LR ${match.cnNo} (${match.billingPartyName || match.consignorName}).`);
            setLrBarcodeModalOpen(false);
          } else {
            setDirectCnSearch(candidate.toUpperCase());
            setValidationError(`Scanned barcode "${candidate}" matched no saved LR/CN.`);
          }
        }}
      />
      <FoxProF2BiltySearchModal
        open={f2SearchOpen}
        onClose={() => setF2SearchOpen(false)}
        consignments={consignments}
        draftTabs={draftTabs}
        onCopyFromCn={handleCopyCnFromF2}
        onSwitchToDraftTab={handleSelectDraftTab}
      />
    </div>
  );
};

export const ConsignmentModule = React.memo(ConsignmentModuleInner);
