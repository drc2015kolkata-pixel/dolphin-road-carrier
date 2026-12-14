import React from 'react';
import {
  ExternalLink,
  FileCode2,
  Plus,
  QrCode,
  Search,
  Trash2,
} from 'lucide-react';
import {
  CompanySettings,
  ConsignmentNote,
  Driver,
  EwbExtensionLog,
  ExtraEwayBill,
  ExtraInsuranceItem,
  ExtraTaxInvoice,
  KantaSlipRow,
  LorryAdvanceRow,
  MultiDriverRow,
  MultiGoodsItem,
  MultiRoleEntityRow,
  MultiVehicleDetailRow,
  MultiWeightRow,
  Party,
  Vehicle,
} from '../types/erp';
import {
  COMMON_REMARK_PRESETS,
  addDropdownItem,
  deleteDropdownItem,
  editDropdownItem,
  upsertDistrictItem,
} from '../lib/dropdownMasterStore';
import { GST_STATE_CODE_OPTIONS, inferGstStateCodeAndName } from '../lib/gstinValidator';
import { downloadNicPartBJson, getEwayBillExpiryState, resolveEffectiveEwbValidUpto } from '../lib/ewayBillUtils';
import { SupportedCountry } from '../lib/postalPinLookup';
import { formatINR, todayISO } from '../lib/formatters';
import { SearchableSelect } from './SearchableSelect';
import { EditableSearchSelect, YesNoSelect } from './EditableSearchSelect';
import { UnlimitedSearchMultiSelect } from './UnlimitedSearchMultiSelect';
import { PinCountryInputs } from './CityPinCountryAutoFill';
import { MultiRoleEntitySelector } from './MultiRoleEntitySelector';
import {
  MultiDriverRepeater,
  MultiEwbRepeater,
  MultiInvoiceRepeater,
  MultiKantaRepeater,
  MultiNoYesToggle,
  MultiVehicleRepeater,
  computeKantaTotals,
} from './MultiFieldToggles';

export interface FoxProBiltyFormBodyProps {
  ownerUid: string;
  company: CompanySettings;
  editingId: string | null;
  readOnly: boolean;
  autoAtomicCn: boolean;
  lastSavedCnNo: string;
  cnNo: string;
  onChangeCnNo: (v: string) => void;
  onRecallCn: (query: string, trigger: 'enter' | 'blur' | 'click' | 'bar') => void;
  refCnNo: string;
  setRefCnNo: (v: string) => void;
  cnDate: string;
  setCnDate: (v: string) => void;
  fromCity: string;
  setFromCity: (v: string) => void;
  toCity: string;
  setToCity: (v: string) => void;
  billedAtBranch: string;
  setBilledAtBranch: (v: string) => void;
  branchDropdownOptions: string[];
  transportMode: string;
  setTransportMode: (v: string) => void;
  bookingBasis: string;
  setBookingBasis: (v: string) => void;
  billingPartyName: string;
  onSelectBillingParty: (name: string) => void;
  billingCustomerParties: Party[];
  onAddBillingPartyOption: (name: string) => Promise<void>;
  creditDaysOption: string;
  setCreditDaysOption: (v: string) => void;
  customCreditDays: string;
  setCustomCreditDays: (v: string) => void;
  creditDayPresets: number[];
  resolvedCreditDays: number;
  applyRouteSmartAutoFill: (party: string, dest: string) => void;
  ewayBillNo: string;
  setEwayBillNo: (v: string) => void;
  ewayBillDate: string;
  setEwayBillDate: (v: string) => void;
  ewayBillValidUpto: string;
  setEwayBillValidUpto: (v: string) => void;
  hasVehicleNo: boolean;
  setHasVehicleNo: (v: boolean) => void;
  originGstNo: string;
  setOriginGstNo: (v: string) => void;
  primaryHsn: string;
  setPrimaryHsn: (v: string) => void;
  billingGstNo: string;
  setBillingGstNo: (v: string) => void;
  hasMultiEwayBill: boolean;
  setHasMultiEwayBill: (v: boolean) => void;
  extraEwayBills: ExtraEwayBill[];
  setExtraEwayBills: React.Dispatch<React.SetStateAction<ExtraEwayBill[]>>;
  ewbExtensions: EwbExtensionLog[];
  setEwbExtensions: React.Dispatch<React.SetStateAction<EwbExtensionLog[]>>;
  ewayPlace: string;
  setEwayPlace: (v: string) => void;
  ewayPinCode: string;
  setEwayPinCode: (v: string) => void;
  ewbTrackerMsg: string | null;
  onOpenEwbQrModal: () => void;
  truckNo: string;
  onSelectVehicle: (v: string) => void;
  vehicles: Vehicle[];
  driverName: string;
  onSelectDriver: (v: string) => void;
  strictDrivers: Driver[];
  drivers: Driver[];
  hasMultiVehicle: boolean;
  setHasMultiVehicle: (v: boolean) => void;
  multiVehicleRows: MultiVehicleDetailRow[];
  setMultiVehicleRows: React.Dispatch<React.SetStateAction<MultiVehicleDetailRow[]>>;
  setExtraVehicles: React.Dispatch<React.SetStateAction<string[]>>;
  deliverAt: string;
  setDeliverAt: (v: string) => void;
  deliveryOffice: string;
  setDeliveryOffice: (v: string) => void;
  deliveryPlaceOptions: string[];
  // Consignor / Consignee
  consignorName: string;
  onSelectConsignor: (v: string) => void;
  consignorParties: Party[];
  consignorAddress: string;
  setConsignorAddress: (v: string) => void;
  consignorGstin: string;
  setConsignorGstin: (v: string) => void;
  consignorHsn: string;
  setConsignorHsn: (v: string) => void;
  consignorPinCode: string;
  setConsignorPinCode: (v: string) => void;
  consignorCountry: SupportedCountry;
  setConsignorCountry: (v: SupportedCountry) => void;
  consigneeName: string;
  onSelectConsignee: (v: string) => void;
  consigneeParties: Party[];
  consigneeAddress: string;
  setConsigneeAddress: (v: string) => void;
  consigneeGstin: string;
  setConsigneeGstin: (v: string) => void;
  consigneeHsn: string;
  setConsigneeHsn: (v: string) => void;
  consigneePinCode: string;
  setConsigneePinCode: (v: string) => void;
  consigneeCountry: SupportedCountry;
  setConsigneeCountry: (v: SupportedCountry) => void;
  stockTransfer: boolean;
  setStockTransfer: (v: boolean) => void;
  remarks: string;
  setRemarks: (v: string) => void;
  freightMode: 'To Pay' | 'Paid' | 'To Be Billed';
  setFreightMode: (v: 'To Pay' | 'Paid' | 'To Be Billed') => void;
  setPaidAmount: (v: string) => void;
  setToPayAmount: (v: string) => void;
  paidAmount: string;
  billToPartyFlag: boolean;
  setBillToPartyFlag: (v: boolean) => void;
  pkgDetails: string;
  setPkgDetails: (v: string) => void;
  isChallanAttached: boolean;
  setIsChallanAttached: (v: boolean) => void;
  hasTaxInvoice: boolean;
  setHasTaxInvoice: (v: boolean) => void;
  // Row B Ledger Columns
  packages: string;
  setPackages: (v: string) => void;
  packageMode: string;
  setPackageMode: (v: string) => void;
  packageModeOptions: string[];
  particulars: string;
  setParticulars: (v: string) => void;
  goodsOptions: string[];
  multiGoodsItems: MultiGoodsItem[];
  setMultiGoodsItems: React.Dispatch<React.SetStateAction<MultiGoodsItem[]>>;
  taxInvNo: string;
  setTaxInvNo: (v: string) => void;
  taxInvDate: string;
  setTaxInvDate: (v: string) => void;
  hasMultiTaxInv: boolean;
  setHasMultiTaxInv: (v: boolean) => void;
  extraTaxInvoices: ExtraTaxInvoice[];
  setExtraTaxInvoices: React.Dispatch<React.SetStateAction<ExtraTaxInvoice[]>>;
  nettWeight: string;
  setNettWeight: (v: string) => void;
  grossWeight: string;
  setGrossWeight: (v: string) => void;
  chargedWeight: string;
  setChargedWeight: (v: string) => void;
  ratePerUnit: string;
  setRatePerUnit: (v: string) => void;
  rateMode: string;
  setRateMode: (v: string) => void;
  rateModeOptions: string[];
  otherCharge: string;
  setOtherCharge: (v: string) => void;
  totalFreight: string;
  setTotalFreight: (v: string) => void;
  totalFreightInputRef: React.RefObject<HTMLInputElement | null>;
  highlightFreightWarning: boolean;
  setHighlightFreightWarning: (v: boolean) => void;
  loadingCharge: string;
  setLoadingCharge: (v: string) => void;
  unloadingCharge: string;
  setUnloadingCharge: (v: string) => void;
  returnLorryCharge: string;
  sttCharge: string;
  setSttCharge: (v: string) => void;
  recomputeTotalFreight: (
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
  ) => void;
  // Row C Bottom Rose
  deliveryModeCode: 'P' | 'G' | 'D';
  setDeliveryModeCode: (v: 'P' | 'G' | 'D') => void;
  setDeliveryType: (v: 'Door Delivery' | 'Port Delivery' | 'Party Delivery' | 'Godown Delivery') => void;
  gstPaidByCode: 'R' | 'E' | 'T';
  setGstPaidByCode: (v: 'R' | 'E' | 'T') => void;
  setGstPaidBy: (v: string) => void;
  brokerName: string;
  onSelectBroker: (v: string) => void;
  brokerMasterParties: Party[];
  valueOfGoods: string;
  setValueOfGoods: (v: string) => void;
  insuranceCo: string;
  setInsuranceCo: (v: string) => void;
  insurancePolicyNo: string;
  setInsurancePolicyNo: (v: string) => void;
  insurancePolicyDate: string;
  setInsurancePolicyDate: (v: string) => void;
  insuranceAmount: string;
  setInsuranceAmount: (v: string) => void;
  riskTakenBy: 'O' | 'C' | 'I';
  setRiskTakenBy: (v: 'O' | 'C' | 'I') => void;
  billAdjustmentDetails: string;
  setBillAdjustmentDetails: (v: string) => void;
  addlDetailsEnabled: boolean;
  setAddlDetailsEnabled: (v: boolean) => void;
  bSaveCnYn: 'Y' | 'N';
  setBSaveCnYn: (v: 'Y' | 'N') => void;
  printPdfYn: 'Y' | 'N';
  setPrintPdfYn: (v: 'Y' | 'N') => void;
  // Addl Details Panel Props
  fromState: string;
  setFromState: (v: string) => void;
  originGstStateCode: string;
  setOriginGstStateCode: (v: string) => void;
  fromDistrict: string;
  setFromDistrict: (v: string) => void;
  fromDistrictOptions: string[];
  fromPinCode: string;
  setFromPinCode: (v: string) => void;
  fromCountry: SupportedCountry;
  setFromCountry: (v: SupportedCountry) => void;
  toState: string;
  setToState: (v: string) => void;
  destGstStateCode: string;
  setDestGstStateCode: (v: string) => void;
  toDistrict: string;
  setToDistrict: (v: string) => void;
  toDistrictOptions: string[];
  toPinCode: string;
  setToPinCode: (v: string) => void;
  toCountry: SupportedCountry;
  setToCountry: (v: SupportedCountry) => void;
  stateOptions: string[];
  ownerName: string;
  onSelectOwner: (v: string) => void;
  ownerAndBrokerParties: Party[];
  ownerMode: 'S' | 'M';
  setOwnerMode: (v: 'S' | 'M') => void;
  additionalOwners: MultiRoleEntityRow[];
  setAdditionalOwners: React.Dispatch<React.SetStateAction<MultiRoleEntityRow[]>>;
  ownerTdsPct: number;
  brokerMode: 'S' | 'M';
  setBrokerMode: (v: 'S' | 'M') => void;
  additionalBrokers: MultiRoleEntityRow[];
  setAdditionalBrokers: React.Dispatch<React.SetStateAction<MultiRoleEntityRow[]>>;
  brokerTdsPct: number;
  driverDlNo: string;
  setDriverDlNo: (v: string) => void;
  driverDlExpiry: string;
  setDriverDlExpiry: (v: string) => void;
  driverMobile: string;
  setDriverMobile: (v: string) => void;
  driverAadhaarNo: string;
  setDriverAadhaarNo: (v: string) => void;
  driverMode: 'S' | 'M';
  setDriverMode: (v: 'S' | 'M') => void;
  driverTdsPct: number;
  hasMultiDriver: boolean;
  setHasMultiDriver: (v: boolean) => void;
  extraDrivers: MultiDriverRow[];
  setExtraDrivers: React.Dispatch<React.SetStateAction<MultiDriverRow[]>>;
  hasMultiWeight: boolean;
  setHasMultiWeight: (v: boolean) => void;
  multiWeights: MultiWeightRow[];
  setMultiWeights: React.Dispatch<React.SetStateAction<MultiWeightRow[]>>;
  hasMultiInsurance: boolean;
  setHasMultiInsurance: (v: boolean) => void;
  extraInsurances: ExtraInsuranceItem[];
  setExtraInsurances: React.Dispatch<React.SetStateAction<ExtraInsuranceItem[]>>;
  hasMultiKanta: boolean;
  setHasMultiKanta: (v: boolean) => void;
  kantaSlipNo: string;
  setKantaSlipNo: (v: string) => void;
  kantaLoadedWt: string;
  setKantaLoadedWt: (v: string) => void;
  kantaUnloadedWt: string;
  setKantaUnloadedWt: (v: string) => void;
  kantaSlips: KantaSlipRow[];
  setKantaSlips: React.Dispatch<React.SetStateAction<KantaSlipRow[]>>;
  // Lorry Hire Details
  lhChallanDate: string;
  setLhChallanDate: (v: string) => void;
  lhChallanNo: string;
  setLhChallanNo: (v: string) => void;
  lhDetnFrom: string;
  setLhDetnFrom: (v: string) => void;
  lhDetnTo: string;
  setLhDetnTo: (v: string) => void;
  lhDetnDays: string;
  setLhDetnDays: (v: string) => void;
  lhDetnPerDay: string;
  setLhDetnPerDay: (v: string) => void;
  lhDetnTotal: string;
  setLhDetnTotal: (v: string) => void;
  lhWeight: string;
  setLhWeight: (v: string) => void;
  lhRate: string;
  setLhRate: (v: string) => void;
  cnHireGross: string;
  setCnHireGross: (v: string) => void;
  lhLoading: string;
  setLhLoading: (v: string) => void;
  lhUnloadingDate: string;
  setLhUnloadingDate: (v: string) => void;
  lhUnloadingAmt: string;
  setLhUnloadingAmt: (v: string) => void;
  lhKantaParking: string;
  setLhKantaParking: (v: string) => void;
  lhShortage: string;
  setLhShortage: (v: string) => void;
  lhDetention: string;
  setLhDetention: (v: string) => void;
  hireAdvances: LorryAdvanceRow[];
  setHireAdvances: React.Dispatch<React.SetStateAction<LorryAdvanceRow[]>>;
  hasMultiAdvance: boolean;
  setHasMultiAdvance: (v: boolean) => void;
  lhRctChlnDt: string;
  setLhRctChlnDt: (v: string) => void;
  lhTds: string;
  setLhTds: (v: string) => void;
  lhBalancePaid: string;
  setLhBalancePaid: (v: string) => void;
  lhExtraAdvance: string;
  setLhExtraAdvance: (v: string) => void;
  lhExtraAdvanceDate: string;
  setLhExtraAdvanceDate: (v: string) => void;
  lhRateMode: string;
  setLhRateMode: (v: string) => void;
  lhDescr: string;
  setLhDescr: (v: string) => void;
  lhTotExtra: string;
  setLhTotExtra: (v: string) => void;
  lhRemarks: string;
  setLhRemarks: (v: string) => void;
  paymentModeOptions: string[];
  // Staff Details
  staffRupees: string;
  setStaffRupees: (v: string) => void;
  staffChallanAmt: string;
  setStaffChallanAmt: (v: string) => void;
  staffTravelling: string;
  setStaffTravelling: (v: string) => void;
  staffMisc: string;
  setStaffMisc: (v: string) => void;
  staffWheels: string;
  setStaffWheels: (v: string) => void;
  staffNameField: string;
  setStaffNameField: (v: string) => void;
  staffAdvAmt: string;
  setStaffAdvAmt: (v: string) => void;
  staffAdvDate: string;
  setStaffAdvDate: (v: string) => void;
  staffPaidAmt: string;
  setStaffPaidAmt: (v: string) => void;
  staffPaidDate: string;
  setStaffPaidDate: (v: string) => void;
  staffBalAmt: string;
  setStaffBalAmt: (v: string) => void;
  staffBalDate: string;
  setStaffBalDate: (v: string) => void;
  // Bill Details Party + 12 Pay Slots
  bpInsrChrgs: string;
  setBpInsrChrgs: (v: string) => void;
  bpCollChrgs: string;
  setBpCollChrgs: (v: string) => void;
  bpSurcharge: string;
  setBpSurcharge: (v: string) => void;
  bpDetention: string;
  setBpDetention: (v: string) => void;
  bpFumigation: string;
  setBpFumigation: (v: string) => void;
  bpAdvanceAmt: string;
  setBpAdvanceAmt: (v: string) => void;
  bpChequeDate: string;
  setBpChequeDate: (v: string) => void;
  bpChequeNo: string;
  setBpChequeNo: (v: string) => void;
  bpAdvExAmt: string;
  setBpAdvExAmt: (v: string) => void;
  bpAdvExDate: string;
  setBpAdvExDate: (v: string) => void;
  bpTdsAmt: string;
  setBpTdsAmt: (v: string) => void;
  bpPaySlots: Array<{ amount: string; date: string; chequeNo: string }>;
  setBpPaySlots: React.Dispatch<
    React.SetStateAction<Array<{ amount: string; date: string; chequeNo: string }>>
  >;
  // Multi-select + unlimited option pools
  bMultiSelections: Record<string, string[]>;
  setBMulti: (key: string, vals: string[]) => void;
  historicalOptions: {
    refCns: string[];
    cities: string[];
    gsts: string[];
    hsns: string[];
    ewbs: string[];
    invoices: string[];
    pkgDetails: string[];
    insCos: string[];
    billAdj: string[];
    challans: string[];
    staffNames: string[];
    wheels: string[];
  };
  buildPayload: (resolvedCnNo?: string) => Omit<ConsignmentNote, 'id' | 'createdAt' | 'updatedAt'>;
}

const fpLabel =
  'bg-[#5B604C] text-white font-semibold text-[11px] px-1.5 py-0.5 leading-tight whitespace-nowrap select-none';
const fpInput =
  'w-full h-6 px-1.5 py-0 bg-white border border-[#5B604C] rounded-none text-slate-900 text-xs focus:outline-none focus:ring-1 focus:ring-black';
const fpSelectInput =
  '!rounded-none !border-[#5B604C] !py-0 !h-6 !text-xs !bg-white !text-slate-900';
const fpYnInput =
  '!rounded-none !border-[#5B604C] !py-0 !h-6 !text-xs !bg-white !text-slate-900 !text-center font-bold uppercase';

export const FoxProBiltyFormBody: React.FC<FoxProBiltyFormBodyProps> = (props) => {
  const {
    ownerUid,
    company,
    readOnly,
    lastSavedCnNo,
    cnNo,
    onChangeCnNo,
    onRecallCn,
    refCnNo,
    setRefCnNo,
    cnDate,
    setCnDate,
    fromCity,
    setFromCity,
    toCity,
    setToCity,
    billedAtBranch,
    setBilledAtBranch,
    branchDropdownOptions,
    transportMode,
    setTransportMode,
    bookingBasis,
    setBookingBasis,
    billingPartyName,
    onSelectBillingParty,
    billingCustomerParties,
    onAddBillingPartyOption,
    creditDaysOption,
    setCreditDaysOption,
    customCreditDays,
    setCustomCreditDays,
    creditDayPresets,
    resolvedCreditDays,
    applyRouteSmartAutoFill,
    ewayBillNo,
    setEwayBillNo,
    ewayBillDate,
    setEwayBillDate,
    ewayBillValidUpto,
    setEwayBillValidUpto,
    hasVehicleNo,
    setHasVehicleNo,
    originGstNo,
    setOriginGstNo,
    primaryHsn,
    setPrimaryHsn,
    billingGstNo,
    setBillingGstNo,
    hasMultiEwayBill,
    setHasMultiEwayBill,
    extraEwayBills,
    setExtraEwayBills,
    ewbExtensions,
    setEwbExtensions,
    ewayPlace,
    setEwayPlace,
    ewayPinCode,
    setEwayPinCode,
    ewbTrackerMsg,
    onOpenEwbQrModal,
    truckNo,
    onSelectVehicle,
    vehicles,
    driverName,
    onSelectDriver,
    strictDrivers,
    drivers,
    hasMultiVehicle,
    setHasMultiVehicle,
    multiVehicleRows,
    setMultiVehicleRows,
    setExtraVehicles,
    deliverAt,
    setDeliverAt,
    deliveryOffice,
    setDeliveryOffice,
    deliveryPlaceOptions,
    consignorName,
    onSelectConsignor,
    consignorParties,
    consignorAddress,
    setConsignorAddress,
    consignorGstin,
    setConsignorGstin,
    consignorHsn,
    setConsignorHsn,
    consignorPinCode,
    setConsignorPinCode,
    consignorCountry,
    setConsignorCountry,
    consigneeName,
    onSelectConsignee,
    consigneeParties,
    consigneeAddress,
    setConsigneeAddress,
    consigneeGstin,
    setConsigneeGstin,
    consigneeHsn,
    setConsigneeHsn,
    consigneePinCode,
    setConsigneePinCode,
    consigneeCountry,
    setConsigneeCountry,
    stockTransfer,
    setStockTransfer,
    remarks,
    setRemarks,
    freightMode,
    setFreightMode,
    setPaidAmount,
    setToPayAmount,
    paidAmount,
    setBillToPartyFlag,
    pkgDetails,
    setPkgDetails,
    isChallanAttached,
    setIsChallanAttached,
    hasTaxInvoice,
    setHasTaxInvoice,
    packages,
    setPackages,
    packageMode,
    setPackageMode,
    packageModeOptions,
    particulars,
    setParticulars,
    goodsOptions,
    multiGoodsItems,
    setMultiGoodsItems,
    taxInvNo,
    setTaxInvNo,
    taxInvDate,
    setTaxInvDate,
    hasMultiTaxInv,
    setHasMultiTaxInv,
    extraTaxInvoices,
    setExtraTaxInvoices,
    nettWeight,
    setNettWeight,
    grossWeight,
    setGrossWeight,
    chargedWeight,
    setChargedWeight,
    ratePerUnit,
    setRatePerUnit,
    rateMode,
    setRateMode,
    rateModeOptions,
    otherCharge,
    setOtherCharge,
    totalFreight,
    setTotalFreight,
    totalFreightInputRef,
    highlightFreightWarning,
    setHighlightFreightWarning,
    loadingCharge,
    setLoadingCharge,
    unloadingCharge,
    setUnloadingCharge,
    returnLorryCharge,
    sttCharge,
    setSttCharge,
    recomputeTotalFreight,
    deliveryModeCode,
    setDeliveryModeCode,
    setDeliveryType,
    gstPaidByCode,
    setGstPaidByCode,
    setGstPaidBy,
    brokerName,
    onSelectBroker,
    brokerMasterParties,
    valueOfGoods,
    setValueOfGoods,
    insuranceCo,
    setInsuranceCo,
    insurancePolicyNo,
    setInsurancePolicyNo,
    insurancePolicyDate,
    setInsurancePolicyDate,
    insuranceAmount,
    setInsuranceAmount,
    riskTakenBy,
    setRiskTakenBy,
    billAdjustmentDetails,
    setBillAdjustmentDetails,
    addlDetailsEnabled,
    setAddlDetailsEnabled,
    bSaveCnYn,
    setBSaveCnYn,
    printPdfYn,
    setPrintPdfYn,
    fromState,
    setFromState,
    originGstStateCode,
    setOriginGstStateCode,
    fromDistrict,
    setFromDistrict,
    fromDistrictOptions,
    fromPinCode,
    setFromPinCode,
    fromCountry,
    setFromCountry,
    toState,
    setToState,
    destGstStateCode,
    setDestGstStateCode,
    toDistrict,
    setToDistrict,
    toDistrictOptions,
    toPinCode,
    setToPinCode,
    toCountry,
    setToCountry,
    stateOptions,
    ownerName,
    onSelectOwner,
    ownerAndBrokerParties,
    ownerMode,
    setOwnerMode,
    additionalOwners,
    setAdditionalOwners,
    ownerTdsPct,
    brokerMode,
    setBrokerMode,
    additionalBrokers,
    setAdditionalBrokers,
    brokerTdsPct,
    driverDlNo,
    setDriverDlNo,
    driverDlExpiry,
    setDriverDlExpiry,
    driverMobile,
    setDriverMobile,
    driverAadhaarNo,
    setDriverAadhaarNo,
    driverMode,
    setDriverMode,
    driverTdsPct,
    hasMultiDriver,
    setHasMultiDriver,
    extraDrivers,
    setExtraDrivers,
    hasMultiWeight,
    setHasMultiWeight,
    multiWeights,
    setMultiWeights,
    hasMultiInsurance,
    setHasMultiInsurance,
    extraInsurances,
    setExtraInsurances,
    hasMultiKanta,
    setHasMultiKanta,
    kantaSlipNo,
    setKantaSlipNo,
    kantaLoadedWt,
    setKantaLoadedWt,
    kantaUnloadedWt,
    setKantaUnloadedWt,
    kantaSlips,
    setKantaSlips,
    lhChallanDate,
    setLhChallanDate,
    lhChallanNo,
    setLhChallanNo,
    lhDetnFrom,
    setLhDetnFrom,
    lhDetnTo,
    setLhDetnTo,
    lhDetnDays,
    setLhDetnDays,
    lhDetnPerDay,
    setLhDetnPerDay,
    lhDetnTotal,
    setLhDetnTotal,
    lhWeight,
    setLhWeight,
    lhRate,
    setLhRate,
    cnHireGross,
    setCnHireGross,
    lhLoading,
    setLhLoading,
    lhUnloadingDate,
    setLhUnloadingDate,
    lhUnloadingAmt,
    setLhUnloadingAmt,
    lhKantaParking,
    setLhKantaParking,
    lhShortage,
    setLhShortage,
    lhDetention,
    setLhDetention,
    hireAdvances,
    setHireAdvances,
    hasMultiAdvance,
    setHasMultiAdvance,
    lhRctChlnDt,
    setLhRctChlnDt,
    lhTds,
    setLhTds,
    lhBalancePaid,
    setLhBalancePaid,
    lhExtraAdvance,
    setLhExtraAdvance,
    lhExtraAdvanceDate,
    setLhExtraAdvanceDate,
    lhRateMode,
    setLhRateMode,
    lhDescr,
    setLhDescr,
    lhTotExtra,
    setLhTotExtra,
    lhRemarks,
    setLhRemarks,
    paymentModeOptions,
    staffRupees,
    setStaffRupees,
    staffChallanAmt,
    setStaffChallanAmt,
    staffTravelling,
    setStaffTravelling,
    staffMisc,
    setStaffMisc,
    staffWheels,
    setStaffWheels,
    staffNameField,
    setStaffNameField,
    staffAdvAmt,
    setStaffAdvAmt,
    staffAdvDate,
    setStaffAdvDate,
    staffPaidAmt,
    setStaffPaidAmt,
    staffPaidDate,
    setStaffPaidDate,
    staffBalAmt,
    setStaffBalAmt,
    staffBalDate,
    setStaffBalDate,
    bpInsrChrgs,
    setBpInsrChrgs,
    bpCollChrgs,
    setBpCollChrgs,
    bpSurcharge,
    setBpSurcharge,
    bpDetention,
    setBpDetention,
    bpFumigation,
    setBpFumigation,
    bpAdvanceAmt,
    setBpAdvanceAmt,
    bpChequeDate,
    setBpChequeDate,
    bpChequeNo,
    setBpChequeNo,
    bpAdvExAmt,
    setBpAdvExAmt,
    bpAdvExDate,
    setBpAdvExDate,
    bpTdsAmt,
    setBpTdsAmt,
    bpPaySlots,
    setBpPaySlots,
    bMultiSelections,
    setBMulti,
    historicalOptions,
    buildPayload,
  } = props;

  // Stacked 4-line address splitting for Consignor & Consignee boxes
  const split3Lines = (raw: string): [string, string, string] => {
    const parts = String(raw || '').split(/\r?\n/);
    return [parts[0] || '', parts[1] || '', parts.slice(2).join(' ') || ''];
  };
  const [consignorL1, consignorL2, consignorL3] = split3Lines(consignorAddress);
  const [consigneeL1, consigneeL2, consigneeL3] = split3Lines(consigneeAddress);
  const updateStackedAddr = (
    setter: (v: string) => void,
    idx: 0 | 1 | 2,
    val: string,
    curr: [string, string, string]
  ) => {
    const next: [string, string, string] = [...curr];
    next[idx] = val;
    setter(next.join('\n').replace(/\n+$/g, ''));
  };

  // Stacked 2-line remarks
  const remLines = String(remarks || '').split(/\r?\n/);
  const remLine1 = remLines[0] || '';
  const remLine2 = remLines.slice(1).join(' ') || '';

  // Lorry Hire live totals (canonical computeLorryNetPayable alignment: gross + detention - trip deductions)
  const lhGrossNum = Number(cnHireGross) || 0;
  const lhEffectiveDetn =
    (Number(lhDetention) || 0) > 0 ? Number(lhDetention) || 0 : Number(lhDetnTotal) || 0;
  const lhGrossWithDetention = Math.round((lhGrossNum + lhEffectiveDetn) * 100) / 100;
  const lhDeductionsSum =
    Math.round(
      ((Number(lhLoading) || 0) +
        (Number(lhUnloadingAmt) || 0) +
        (Number(lhKantaParking) || 0) +
        (Number(lhShortage) || 0)) *
        100
    ) / 100;
  const lhTotalFreightNum = Math.max(
    0,
    Math.round((lhGrossWithDetention - lhDeductionsSum) * 100) / 100
  );
  const primaryAdvAmt = Number(hireAdvances[0]?.amount || 0);
  const totalHireAdvPaid =
    Math.round(hireAdvances.reduce((s, a) => s + (Number(a.amount) || 0), 0) * 100) / 100;
  const lhComputedBalance = Math.max(
    0,
    Math.round(
      (lhTotalFreightNum - totalHireAdvPaid - (Number(lhTds) || 0) - (Number(lhExtraAdvance) || 0)) *
        100
    ) / 100
  );

  // Bill Details (Party) live bill sum + payment due
  const bpBillAmountNum = Math.round(
    ((Number(bpInsrChrgs) || 0) +
      (Number(bpCollChrgs) || 0) +
      (Number(loadingCharge) || 0) +
      (Number(unloadingCharge) || 0) +
      (Number(bpSurcharge) || 0) +
      (Number(bpDetention) || 0) +
      (Number(sttCharge) || 0) +
      (Number(bpFumigation) || 0) +
      (Number(otherCharge) || 0)) *
      100
  ) / 100;
  const bpSlotsPaidSum = bpPaySlots.reduce((s, sl) => s + (Number(sl.amount) || 0), 0);
  const bpPaymentDueNum = Math.max(
    0,
    Math.round(
      ((Number(totalFreight) || 0) +
        bpBillAmountNum -
        (Number(bpAdvanceAmt) || 0) -
        bpSlotsPaidSum -
        (Number(bpTdsAmt) || 0)) *
        100
    ) / 100
  );

  const payBasisShort = freightMode === 'Paid' ? 'P' : freightMode === 'To Be Billed' ? 'B' : 'T';

  return (
    <div className="bg-[#8E8728] border-[3px] border-[#3870B8] p-2 sm:p-2.5 space-y-1.5 text-xs shadow-inner">
      {/* Window Caption Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[#6C661A]">
        <div className="flex items-center gap-1.5 min-w-[200px]">
          <span className={fpLabel}>BRANCH</span>
          <div className="w-48">
            <UnlimitedSearchMultiSelect
              ariaLabel="BRANCH"
              value={billedAtBranch}
              onChange={setBilledAtBranch}
              selectedValues={bMultiSelections.branch || []}
              onChangeSelectedValues={(vals) => setBMulti('branch', vals)}
              options={branchDropdownOptions}
              storageKey="drc_bilty_branch_opts"
              placeholder="KOLKATA"
              uppercase
              inputClassName={`${fpSelectInput} !bg-[#FFF7C2] font-bold`}
            />
          </div>
        </div>

        <h2 className="bg-black text-white underline font-extrabold tracking-wide px-3 py-0.5 text-sm sm:text-base uppercase">
          BILTY RECORDS ENTRY
        </h2>

        <div className="flex items-center gap-1.5">
          <span className={fpLabel}>Last CN</span>
          <input
            type="text"
            readOnly
            value={lastSavedCnNo}
            className="w-28 h-6 px-1.5 bg-white border border-[#5B604C] font-mono-num text-xs font-bold text-slate-800"
          />
        </div>
      </div>

      {/* Top Olive Grid — Row 1: CN Note, Ref CN Note, CN Date, From, TO */}
      <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
        <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>CN Note :</span>
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              required
              value={cnNo}
              onChange={(e) => onChangeCnNo(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onRecallCn(cnNo, 'enter');
                }
              }}
              onBlur={() => onRecallCn(cnNo, 'blur')}
              className={`${fpInput} pr-6 font-mono-num font-bold`}
            />
            <button
              type="button"
              onClick={() => onRecallCn(cnNo, 'click')}
              title="Recall CN Note"
              className="absolute right-1 top-1/2 -translate-y-1/2 text-slate-600 hover:text-black cursor-pointer"
            >
              <Search className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>Ref CN Note:</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Ref CN Note"
              value={refCnNo}
              onChange={setRefCnNo}
              selectedValues={bMultiSelections.refCnNo || []}
              onChangeSelectedValues={(vals) => setBMulti('refCnNo', vals)}
              options={historicalOptions.refCns}
              storageKey="drc_bilty_ref_cn_opts"
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>CN Date :</span>
          <input
            type="date"
            required
            value={cnDate}
            onChange={(e) => setCnDate(e.target.value)}
            className={`${fpInput} font-mono-num`}
          />
        </div>

        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>From :</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="From City"
              value={fromCity}
              onChange={setFromCity}
              selectedValues={bMultiSelections.fromCity || []}
              onChangeSelectedValues={(vals) => setBMulti('fromCity', vals)}
              options={historicalOptions.cities}
              storageKey="drc_bilty_from_city_opts"
              required
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>TO :</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="To City"
              value={toCity}
              onChange={(val) => {
                setToCity(val);
                applyRouteSmartAutoFill(billingPartyName || consignorName, val);
              }}
              selectedValues={bMultiSelections.toCity || []}
              onChangeSelectedValues={(vals) => setBMulti('toCity', vals)}
              options={historicalOptions.cities}
              storageKey="drc_bilty_to_city_opts"
              required
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
        </div>
      </div>

      {/* Top Olive Grid — Row 2: [R]ail / Roa[D] / [A]ir, [P]arty / [F]ranchise / [C]ash, Billing Party, Billed At */}
      <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>[R]ail / Roa[D] / [A]ir :</span>
          <div className="w-16 shrink-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Transport Mode R D A"
              value={transportMode}
              onChange={setTransportMode}
              selectedValues={bMultiSelections.transportMode || []}
              onChangeSelectedValues={(vals) => setBMulti('transportMode', vals)}
              options={['Road', 'Rail', 'Air', 'D', 'R', 'A']}
              storageKey="drc_bilty_tmode_opts"
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>[P]arty / [F]ranchise/ [C]ash :</span>
          <div className="w-16 shrink-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Booking Basis P F C"
              value={bookingBasis}
              onChange={setBookingBasis}
              selectedValues={bMultiSelections.bookingBasis || []}
              onChangeSelectedValues={(vals) => setBMulti('bookingBasis', vals)}
              options={['Party', 'Franchise', 'Cash', 'P', 'F', 'C']}
              storageKey="drc_bilty_bbasis_opts"
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-5 flex items-center gap-1">
          <span className={fpLabel}>Billing Party : *</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Billing Party"
              value={billingPartyName}
              onChange={(val) => {
                onSelectBillingParty(val);
                applyRouteSmartAutoFill(val, toCity);
              }}
              selectedValues={bMultiSelections.billingParty || []}
              onChangeSelectedValues={(vals) => setBMulti('billingParty', vals)}
              options={billingCustomerParties.map((p) => p.name)}
              onAddOption={onAddBillingPartyOption}
              storageKey="drc_bilty_billing_party_opts"
              placeholder="Search unlimited Billing Parties..."
              required
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>Billed At :</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Billed At"
              value={billedAtBranch}
              onChange={setBilledAtBranch}
              selectedValues={bMultiSelections.billedAt || []}
              onChangeSelectedValues={(vals) => setBMulti('billedAt', vals)}
              options={[...branchDropdownOptions, ...deliveryPlaceOptions]}
              storageKey="drc_bilty_billed_at_opts"
              inputClassName={fpSelectInput}
            />
          </div>
        </div>
      </div>

      {/* Top Olive Grid — Row 3: E-Way Bill No, Validity, Input Vehicle No, GST No, HSN, GST No, Multi EWB */}
      <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>E - Way Bill No</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="E-Way Bill No"
              value={ewayBillNo}
              onChange={setEwayBillNo}
              selectedValues={bMultiSelections.ewayBillNo || []}
              onChangeSelectedValues={(vals) => setBMulti('ewayBillNo', vals)}
              options={historicalOptions.ewbs}
              storageKey="drc_bilty_ewb_opts"
              inputClassName={`${fpSelectInput} font-mono-num`}
            />
          </div>
          <button
            type="button"
            onClick={onOpenEwbQrModal}
            title="Scan EWB QR"
            className="h-6 px-1.5 bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer"
          >
            <QrCode className="w-3 h-3" />
          </button>
        </div>

        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>E - Way Bill validity</span>
          <input
            type="datetime-local"
            value={ewayBillValidUpto}
            onChange={(e) => setEwayBillValidUpto(e.target.value)}
            className={`${fpInput} font-mono-num text-[10px]`}
          />
        </div>

        <div className="col-span-1 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>Input Vehicle No (Y/N)</span>
          <div className="w-12 shrink-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Input Vehicle No Y/N"
              value={hasVehicleNo ? 'Y' : 'N'}
              onChange={(v) => setHasVehicleNo(v.trim().toUpperCase() !== 'N')}
              options={['Y', 'N']}
              multiSelect={false}
              inputClassName={fpYnInput}
            />
          </div>
        </div>

        <div className="col-span-1 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>G.S.T. No.</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Origin GST No"
              value={originGstNo}
              onChange={setOriginGstNo}
              selectedValues={bMultiSelections.originGstNo || []}
              onChangeSelectedValues={(vals) => setBMulti('originGstNo', vals)}
              options={historicalOptions.gsts}
              storageKey="drc_bilty_origin_gst_opts"
              uppercase
              inputClassName={`${fpSelectInput} font-mono-num`}
            />
          </div>
        </div>

        <div className="col-span-1 lg:col-span-1 flex items-center gap-1">
          <span className={fpLabel}>HSN</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Primary HSN"
              value={primaryHsn}
              onChange={setPrimaryHsn}
              selectedValues={bMultiSelections.primaryHsn || []}
              onChangeSelectedValues={(vals) => setBMulti('primaryHsn', vals)}
              options={historicalOptions.hsns}
              storageKey="drc_bilty_hsn_opts"
              inputClassName={`${fpSelectInput} font-mono-num`}
            />
          </div>
        </div>

        <div className="col-span-1 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>G.S.T. No.</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Billing GST No"
              value={billingGstNo}
              onChange={setBillingGstNo}
              selectedValues={bMultiSelections.billingGstNo || []}
              onChangeSelectedValues={(vals) => setBMulti('billingGstNo', vals)}
              options={historicalOptions.gsts}
              storageKey="drc_bilty_billing_gst_opts"
              uppercase
              inputClassName={`${fpSelectInput} font-mono-num`}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-1 flex items-center gap-1">
          <span className={fpLabel}>Multi EWB (Y/N):</span>
          <div className="w-11 shrink-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Multi EWB Y/N"
              value={hasMultiEwayBill ? 'Y' : 'N'}
              onChange={(v) => {
                const next = v.trim().toUpperCase() === 'Y';
                setHasMultiEwayBill(next);
                if (next && extraEwayBills.length === 0 && ewbExtensions.length === 0) {
                  setExtraEwayBills([
                    { no: '', date: ewayBillDate || cnDate || todayISO(), validUpto: ewayBillValidUpto || '' },
                  ]);
                }
              }}
              options={['N', 'Y']}
              multiSelect={false}
              inputClassName={fpYnInput}
            />
          </div>
        </div>
      </div>

      {/* Top Olive Grid — Row 4: EWB Date, Vehicle No, DRIVER'S NAME, Multi Lorry (Y/N), Deliver At */}
      <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
        <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
          <span className={fpLabel}>EWB Dt</span>
          <input
            type="date"
            aria-label="E-Way Bill Date"
            value={ewayBillDate}
            onChange={(e) => setEwayBillDate(e.target.value)}
            className={`${fpInput} font-mono-num`}
          />
        </div>

        <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>Vehicle No</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Vehicle No"
              disabled={!hasVehicleNo}
              required={hasVehicleNo}
              value={hasVehicleNo ? truckNo : 'NO VEHICLE'}
              onChange={onSelectVehicle}
              selectedValues={bMultiSelections.vehicles || []}
              onChangeSelectedValues={(vals) => setBMulti('vehicles', vals)}
              options={vehicles.map((v) => v.truckNo)}
              storageKey="drc_bilty_vehicle_opts"
              uppercase
              inputClassName={`${fpSelectInput} font-mono-num font-bold`}
            />
          </div>
        </div>

        <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>DRIVER&apos;S NAME</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Driver Name"
              disabled={!hasVehicleNo}
              value={driverName}
              onChange={onSelectDriver}
              selectedValues={bMultiSelections.drivers || []}
              onChangeSelectedValues={(vals) => setBMulti('drivers', vals)}
              options={strictDrivers.map((d) => d.name)}
              storageKey="drc_bilty_driver_opts"
              inputClassName={fpSelectInput}
            />
          </div>
        </div>

        <div className="col-span-1 lg:col-span-1 flex items-center gap-1">
          <span className={fpLabel}>Multi Lorry (Y/N)</span>
          <div className="w-11 shrink-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Multi Lorry Y/N"
              value={hasMultiVehicle ? 'Y' : 'N'}
              onChange={(v) => {
                const next = v.trim().toUpperCase() === 'Y';
                setHasMultiVehicle(next);
                if (next && multiVehicleRows.length === 0) {
                  setMultiVehicleRows([{ truckNo: '', transshipmentPoint: '', hireAmount: 0 }]);
                }
              }}
              options={['N', 'Y']}
              multiSelect={false}
              inputClassName={fpYnInput}
            />
          </div>
        </div>

        <div className="col-span-1 lg:col-span-3 flex items-center gap-1">
          <span className={fpLabel}>Deliver At :</span>
          <div className="flex-1 min-w-0">
            <UnlimitedSearchMultiSelect
              ariaLabel="Deliver At"
              value={deliverAt || deliveryOffice}
              onChange={(v) => {
                setDeliverAt(v);
                setDeliveryOffice(v);
              }}
              selectedValues={bMultiSelections.deliverAt || []}
              onChangeSelectedValues={(vals) => setBMulti('deliverAt', vals)}
              options={deliveryPlaceOptions}
              onAddOption={(val) => addDropdownItem(ownerUid, company, 'deliveryPlaces', val)}
              storageKey="drc_bilty_deliver_at_opts"
              inputClassName={fpSelectInput}
            />
          </div>
        </div>
      </div>

      {/* Inline Expanders when Multi EWB or Multi Lorry toggled Y */}
      {(hasMultiEwayBill || ewbExtensions.length > 0) && (
        <div className="bg-white/95 border border-[#5B604C] p-2">
          <MultiEwbRepeater
            extraEwbs={extraEwayBills}
            onChangeExtraEwbs={setExtraEwayBills}
            extensions={ewbExtensions}
            onChangeExtensions={setEwbExtensions}
            defaultDate={ewayBillDate || cnDate}
          />
        </div>
      )}
      {hasVehicleNo && hasMultiVehicle && (
        <div className="bg-white/95 border border-[#5B604C] p-2">
          <MultiVehicleRepeater
            rows={multiVehicleRows}
            onChange={(next) => {
              setMultiVehicleRows(next);
              setExtraVehicles(next.map((r) => r.truckNo.trim().toUpperCase()).filter(Boolean));
            }}
            vehicles={vehicles}
          />
        </div>
      )}

      {/* MIDDLE ROSE / MAUVE BILTY CARD (#C8848C) — Matches Both Photos */}
      <div className="bg-[#C8848C] border-2 border-[#9B5E65] p-2 space-y-2">
        {/* Row A: CONSIGNOR | CONSIGNEE | REMARKS + PayBasis + PKG Details + Challan Attached */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2">
          {/* CONSIGNOR :- */}
          <div className="lg:col-span-4 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className={fpLabel}>CONSIGNOR : -</span>
              <span className="text-[10px] font-bold text-[#3D1B1F]">
                Name (Search/Multi) + 3 Address Lines
              </span>
            </div>
            <div className="border border-[#5B604C] bg-white divide-y divide-slate-300">
              <UnlimitedSearchMultiSelect
                ariaLabel="Consignor Name"
                value={consignorName}
                onChange={onSelectConsignor}
                selectedValues={bMultiSelections.consignor || []}
                onChangeSelectedValues={(vals) => setBMulti('consignor', vals)}
                options={consignorParties.map((p) => p.name)}
                storageKey="drc_bilty_consignor_opts"
                placeholder="Select or search Consignor..."
                required
                inputClassName="!border-0 !rounded-none !h-6 !py-0 !text-xs font-bold"
              />
              <input
                type="text"
                aria-label="Consignor Address Line 1"
                value={consignorL1}
                onChange={(e) =>
                  updateStackedAddr(setConsignorAddress, 0, e.target.value, [consignorL1, consignorL2, consignorL3])
                }
                placeholder="Address Line 1"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
              <input
                type="text"
                aria-label="Consignor Address Line 2"
                value={consignorL2}
                onChange={(e) =>
                  updateStackedAddr(setConsignorAddress, 1, e.target.value, [consignorL1, consignorL2, consignorL3])
                }
                placeholder="Address Line 2"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
              <input
                type="text"
                aria-label="Consignor Address Line 3"
                value={consignorL3}
                onChange={(e) =>
                  updateStackedAddr(setConsignorAddress, 2, e.target.value, [consignorL1, consignorL2, consignorL3])
                }
                placeholder="City / State / PIN"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <div className="col-span-7 flex items-center gap-1">
                <span className={fpLabel}>G.S.T. No.</span>
                <div className="flex-1 min-w-0">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Consignor GSTIN"
                    value={consignorGstin}
                    onChange={(v) => setConsignorGstin(v.toUpperCase())}
                    selectedValues={bMultiSelections.consignorGstin || []}
                    onChangeSelectedValues={(vals) => setBMulti('consignorGstin', vals)}
                    options={historicalOptions.gsts}
                    storageKey="drc_bilty_cnee_gst_opts"
                    uppercase
                    inputClassName={`${fpSelectInput} font-mono-num`}
                  />
                </div>
              </div>
              <div className="col-span-5 flex items-center gap-1">
                <span className={fpLabel}>HSN</span>
                <div className="flex-1 min-w-0">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Consignor HSN"
                    value={consignorHsn}
                    onChange={setConsignorHsn}
                    selectedValues={bMultiSelections.consignorHsn || []}
                    onChangeSelectedValues={(vals) => setBMulti('consignorHsn', vals)}
                    options={historicalOptions.hsns}
                    storageKey="drc_bilty_cnor_hsn_opts"
                    inputClassName={`${fpSelectInput} font-mono-num`}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* CONSIGNEE :- */}
          <div className="lg:col-span-4 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className={fpLabel}>CONSIGNEE : -</span>
              <span className="text-[10px] font-bold text-[#3D1B1F]">
                Name (Search/Multi) + 3 Address Lines
              </span>
            </div>
            <div className="border border-[#5B604C] bg-white divide-y divide-slate-300">
              <UnlimitedSearchMultiSelect
                ariaLabel="Consignee Name"
                value={consigneeName}
                onChange={onSelectConsignee}
                selectedValues={bMultiSelections.consignee || []}
                onChangeSelectedValues={(vals) => setBMulti('consignee', vals)}
                options={consigneeParties.map((p) => p.name)}
                storageKey="drc_bilty_consignee_opts"
                placeholder="Select or search Consignee..."
                required
                inputClassName="!border-0 !rounded-none !h-6 !py-0 !text-xs font-bold"
              />
              <input
                type="text"
                aria-label="Consignee Address Line 1"
                value={consigneeL1}
                onChange={(e) =>
                  updateStackedAddr(setConsigneeAddress, 0, e.target.value, [consigneeL1, consigneeL2, consigneeL3])
                }
                placeholder="Address Line 1"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
              <input
                type="text"
                aria-label="Consignee Address Line 2"
                value={consigneeL2}
                onChange={(e) =>
                  updateStackedAddr(setConsigneeAddress, 1, e.target.value, [consigneeL1, consigneeL2, consigneeL3])
                }
                placeholder="Address Line 2"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
              <input
                type="text"
                aria-label="Consignee Address Line 3"
                value={consigneeL3}
                onChange={(e) =>
                  updateStackedAddr(setConsigneeAddress, 2, e.target.value, [consigneeL1, consigneeL2, consigneeL3])
                }
                placeholder="City / State / PIN"
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <div className="col-span-7 flex items-center gap-1">
                <span className={fpLabel}>G.S.T. No.</span>
                <div className="flex-1 min-w-0">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Consignee GSTIN"
                    value={consigneeGstin}
                    onChange={(v) => setConsigneeGstin(v.toUpperCase())}
                    selectedValues={bMultiSelections.consigneeGstin || []}
                    onChangeSelectedValues={(vals) => setBMulti('consigneeGstin', vals)}
                    options={historicalOptions.gsts}
                    storageKey="drc_bilty_cnee_gst_opts"
                    uppercase
                    inputClassName={`${fpSelectInput} font-mono-num`}
                  />
                </div>
              </div>
              <div className="col-span-5 flex items-center gap-1">
                <span className={fpLabel}>HSN</span>
                <div className="flex-1 min-w-0">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Consignee HSN"
                    value={consigneeHsn}
                    onChange={setConsigneeHsn}
                    selectedValues={bMultiSelections.consigneeHsn || []}
                    onChangeSelectedValues={(vals) => setBMulti('consigneeHsn', vals)}
                    options={historicalOptions.hsns}
                    storageKey="drc_bilty_cnee_hsn_opts"
                    inputClassName={`${fpSelectInput} font-mono-num`}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Stock Transfer, REMARKS, [T]o Pay/[P]aid/T.[B].B., PKG Details, As per Challan Attached */}
          <div className="lg:col-span-4 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className={fpLabel}>REMARKS</span>
              <div className="flex items-center gap-1">
                <span className={fpLabel}>Stock Transfer (Y/N) :</span>
                <div className="w-11">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Stock Transfer Y/N"
                    value={stockTransfer ? 'Y' : 'N'}
                    onChange={(v) => setStockTransfer(v.trim().toUpperCase() === 'Y')}
                    options={['N', 'Y']}
                    multiSelect={false}
                    inputClassName={fpYnInput}
                  />
                </div>
              </div>
            </div>

            <div className="border border-[#5B604C] bg-white divide-y divide-slate-300">
              <UnlimitedSearchMultiSelect
                ariaLabel="Remarks Preset"
                value={remLine1}
                onChange={(val) =>
                  setRemarks(remLine2 ? `${val}\n${remLine2}` : val)
                }
                selectedValues={bMultiSelections.remarks || []}
                onChangeSelectedValues={(vals) => setBMulti('remarks', vals)}
                options={COMMON_REMARK_PRESETS}
                storageKey="drc_bilty_remarks_opts"
                placeholder="Remarks / preset..."
                inputClassName="!border-0 !rounded-none !h-6 !py-0 !text-xs"
              />
              <input
                type="text"
                aria-label="Remarks Line 2"
                value={remLine2}
                onChange={(e) =>
                  setRemarks(e.target.value ? `${remLine1}\n${e.target.value}` : remLine1)
                }
                placeholder="Additional remarks line..."
                className="w-full h-6 px-1.5 text-xs bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 pt-0.5">
              <span className={fpLabel}>[T]o Pay / [P]aid / T.[B].B. :</span>
              <div className="w-16">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Pay Basis T P B"
                  value={payBasisShort}
                  onChange={(val) => {
                    const c = val.trim().toUpperCase();
                    const next =
                      c.startsWith('P') || c === 'PAID'
                        ? 'Paid'
                        : c.startsWith('B') || c.includes('TBB')
                          ? 'To Be Billed'
                          : 'To Pay';
                    setFreightMode(next);
                    if (next === 'Paid') {
                      setPaidAmount(totalFreight || '0');
                      setToPayAmount('0');
                      setBillToPartyFlag(false);
                    } else if (next === 'To Pay') {
                      setToPayAmount(totalFreight || '0');
                      setPaidAmount('0');
                      setBillToPartyFlag(false);
                    } else {
                      setBillToPartyFlag(true);
                    }
                  }}
                  options={['T', 'P', 'B', 'To Pay', 'Paid', 'To Be Billed']}
                  storageKey="drc_bilty_paybasis_opts"
                  inputClassName={fpYnInput}
                />
              </div>
            </div>

            <div className="flex items-center gap-1">
              <span className={fpLabel}>PKG Details</span>
              <div className="flex-1 min-w-0">
                <UnlimitedSearchMultiSelect
                  ariaLabel="PKG Details"
                  value={pkgDetails}
                  onChange={setPkgDetails}
                  selectedValues={bMultiSelections.pkgDetails || []}
                  onChangeSelectedValues={(vals) => setBMulti('pkgDetails', vals)}
                  options={historicalOptions.pkgDetails}
                  storageKey="drc_bilty_pkg_details_opts"
                  inputClassName={fpSelectInput}
                />
              </div>
            </div>

            <div className="flex items-center gap-1">
              <span className={fpLabel}>As per Challan Attached :</span>
              <div className="w-12">
                <UnlimitedSearchMultiSelect
                  ariaLabel="As per Challan Attached Y/N"
                  value={isChallanAttached ? 'Y' : 'N'}
                  onChange={(v) => {
                    const yes = v.trim().toUpperCase() !== 'N';
                    setIsChallanAttached(yes);
                    setHasTaxInvoice(yes);
                  }}
                  options={['Y', 'N']}
                  multiSelect={false}
                  inputClassName={fpYnInput}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Row B: 12 Compact Ledger Columns matching Photo Exact Order */}
        <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1 pt-1">
          <div>
            <div className={fpLabel}>No PKG</div>
            <input
              type="text"
              value={packages}
              onChange={(e) => setPackages(e.target.value)}
              placeholder="0"
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Mode</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Package Mode"
              value={packageMode}
              onChange={(val) => {
                setPackageMode(val);
                if (val === 'MULTI' && multiGoodsItems.length === 0) {
                  setMultiGoodsItems([
                    { description: particulars || '', packages: Number(packages) || 1, packageMode: 'BOXES', weightKg: 0 },
                  ]);
                }
              }}
              selectedValues={bMultiSelections.packageMode || []}
              onChangeSelectedValues={(vals) => setBMulti('packageMode', vals)}
              options={packageModeOptions}
              onAddOption={(val) => addDropdownItem(ownerUid, company, 'packageModes', val)}
              storageKey="drc_bilty_pkg_mode_opts"
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
          <div className="lg:col-span-2">
            <div className={fpLabel}>Description of package</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Description of package"
              value={particulars}
              onChange={(val) => {
                setParticulars(val);
                if (val === 'MULTI') {
                  setPackageMode('MULTI');
                  if (multiGoodsItems.length === 0) {
                    setMultiGoodsItems([{ description: '', packages: 1, packageMode: 'BOXES', weightKg: 0 }]);
                  }
                }
              }}
              selectedValues={bMultiSelections.particulars || []}
              onChangeSelectedValues={(vals) => setBMulti('particulars', vals)}
              options={goodsOptions}
              onAddOption={(val) => addDropdownItem(ownerUid, company, 'goodsTypes', val)}
              storageKey="drc_bilty_goods_opts"
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
          <div>
            <div className={fpLabel}>Invoice No</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Invoice No"
              disabled={!hasTaxInvoice}
              value={hasTaxInvoice ? taxInvNo : 'NO INV'}
              onChange={setTaxInvNo}
              selectedValues={bMultiSelections.taxInvNo || []}
              onChangeSelectedValues={(vals) => setBMulti('taxInvNo', vals)}
              options={historicalOptions.invoices}
              storageKey="drc_bilty_tax_inv_opts"
              uppercase
              inputClassName={`${fpSelectInput} font-mono-num`}
            />
          </div>
          <div>
            <div className={fpLabel}>Inv. Date</div>
            <input
              type="date"
              disabled={!hasTaxInvoice}
              value={taxInvDate}
              onChange={(e) => setTaxInvDate(e.target.value)}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div>
            <div className={fpLabel}>Act Wght</div>
            <input
              type="number"
              step="0.001"
              value={nettWeight}
              onChange={(e) => {
                const nw = e.target.value;
                setNettWeight(nw);
                if (!chargedWeight || chargedWeight === '0') setChargedWeight(nw);
                recomputeTotalFreight(
                  rateMode,
                  ratePerUnit,
                  nw,
                  chargedWeight || nw,
                  otherCharge,
                  loadingCharge,
                  unloadingCharge,
                  returnLorryCharge,
                  sttCharge,
                  paidAmount
                );
              }}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Gross Wght</div>
            <input
              type="number"
              step="0.001"
              value={grossWeight}
              onChange={(e) => setGrossWeight(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Chrgd Wt</div>
            <input
              type="number"
              step="0.001"
              value={chargedWeight}
              onChange={(e) => {
                const cw = e.target.value;
                setChargedWeight(cw);
                recomputeTotalFreight(
                  rateMode,
                  ratePerUnit,
                  nettWeight,
                  cw,
                  otherCharge,
                  loadingCharge,
                  unloadingCharge,
                  returnLorryCharge,
                  sttCharge,
                  paidAmount
                );
              }}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Rate</div>
            <input
              type="number"
              step="0.01"
              value={ratePerUnit}
              onChange={(e) => {
                const r = e.target.value;
                setRatePerUnit(r);
                recomputeTotalFreight(
                  rateMode,
                  r,
                  nettWeight,
                  chargedWeight,
                  otherCharge,
                  loadingCharge,
                  unloadingCharge,
                  returnLorryCharge,
                  sttCharge,
                  paidAmount
                );
              }}
              placeholder="0.00"
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Rate Mode</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Rate Mode"
              value={rateMode}
              onChange={(rm) => {
                setRateMode(rm);
                recomputeTotalFreight(
                  rm,
                  ratePerUnit,
                  nettWeight,
                  chargedWeight,
                  otherCharge,
                  loadingCharge,
                  unloadingCharge,
                  returnLorryCharge,
                  sttCharge,
                  paidAmount
                );
              }}
              selectedValues={bMultiSelections.rateMode || []}
              onChangeSelectedValues={(vals) => setBMulti('rateMode', vals)}
              options={rateModeOptions}
              onAddOption={(val) => addDropdownItem(ownerUid, company, 'rateModes', val)}
              storageKey="drc_bilty_rate_mode_opts"
              inputClassName={fpSelectInput}
            />
          </div>
          <div className="grid grid-cols-2 gap-1">
            <div>
              <div className={fpLabel}>Oth. Chgs</div>
              <input
                type="number"
                step="0.01"
                value={otherCharge}
                onChange={(e) => {
                  const oc = e.target.value;
                  setOtherCharge(oc);
                  recomputeTotalFreight(
                    rateMode,
                    ratePerUnit,
                    nettWeight,
                    chargedWeight,
                    oc,
                    loadingCharge,
                    unloadingCharge,
                    returnLorryCharge,
                    sttCharge,
                    paidAmount
                  );
                }}
                className={`${fpInput} font-mono-num text-right`}
              />
            </div>
            <div>
              <div className={fpLabel}>Total Frt</div>
              <input
                ref={totalFreightInputRef}
                type="number"
                step="0.01"
                value={totalFreight}
                onChange={(e) => {
                  setTotalFreight(e.target.value);
                  setHighlightFreightWarning(false);
                }}
                className={`${fpInput} font-mono-num text-right font-extrabold ${
                  highlightFreightWarning ? '!bg-amber-200 border-red-600' : ''
                }`}
              />
            </div>
          </div>
        </div>

        {/* Multi-Goods Dynamic Table when Mode/Desc = MULTI */}
        {(packageMode === 'MULTI' || particulars === 'MULTI' || multiGoodsItems.length > 0) && (
          <div className="p-2 bg-white/95 border border-[#5B604C] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-indigo-950 text-[11px]">
                Multi-Goods Schedule ({multiGoodsItems.length} rows)
              </span>
              <button
                type="button"
                onClick={() =>
                  setMultiGoodsItems((prev) =>
                    prev.length < 50 ? [...prev, { description: '', packages: 1, packageMode: 'BOXES', weightKg: 0 }] : prev
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-700 text-white text-[10px] font-bold cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add Item
              </button>
            </div>
            {multiGoodsItems.map((item, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-1">
                <input
                  type="number"
                  value={item.packages}
                  onChange={(e) =>
                    setMultiGoodsItems((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, packages: Number(e.target.value) || 0 } : r))
                    )
                  }
                  placeholder="Pkgs"
                  className="col-span-2 px-1.5 py-0.5 border border-slate-300 font-mono-num text-[11px]"
                />
                <input
                  type="text"
                  value={item.packageMode}
                  onChange={(e) =>
                    setMultiGoodsItems((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, packageMode: e.target.value.toUpperCase() } : r))
                    )
                  }
                  placeholder="Mode"
                  className="col-span-2 px-1.5 py-0.5 border border-slate-300 uppercase text-[11px]"
                />
                <input
                  type="text"
                  value={item.description}
                  onChange={(e) =>
                    setMultiGoodsItems((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, description: e.target.value } : r))
                    )
                  }
                  placeholder={`Item #${idx + 1}`}
                  className="col-span-5 px-1.5 py-0.5 border border-slate-300 text-[11px]"
                />
                <input
                  type="number"
                  step="0.01"
                  value={item.weightKg}
                  onChange={(e) =>
                    setMultiGoodsItems((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, weightKg: Number(e.target.value) || 0 } : r))
                    )
                  }
                  placeholder="Wt"
                  className="col-span-2 px-1.5 py-0.5 border border-slate-300 font-mono-num text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => setMultiGoodsItems((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 text-red-600 font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Row C: Mode Of Delivery, GST Paid By, Broker's Name, Value, Insurance, Risk, Bill Adj, Delivery Details, Addl/Save/Print */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 pt-1 items-start">
          {/* Col 1: Mode Of Delivery (P/G/D) */}
          <div className="lg:col-span-2 space-y-1">
            <div className="bg-[#5B604C] text-white text-[10px] font-semibold px-1.5 py-1 leading-snug">
              Mode Of Delivery :
              <br />
              (P)arty / (G)odown /(D)ock
            </div>
            <div className="w-16">
              <UnlimitedSearchMultiSelect
                ariaLabel="Mode of Delivery P G D"
                value={deliveryModeCode}
                onChange={(val) => {
                  const c = (val.trim().toUpperCase()[0] || 'P') as 'P' | 'G' | 'D';
                  const validCode = c === 'G' || c === 'D' ? c : 'P';
                  setDeliveryModeCode(validCode);
                  setDeliveryType(
                    validCode === 'D'
                      ? 'Door Delivery'
                      : validCode === 'G'
                        ? 'Godown Delivery'
                        : 'Party Delivery'
                  );
                }}
                options={['P', 'G', 'D']}
                multiSelect={false}
                inputClassName={fpYnInput}
              />
            </div>
          </div>

          {/* Col 2: GST paid by R/E/T */}
          <div className="lg:col-span-2 space-y-1">
            <div className="bg-[#5B604C] text-white text-[10px] font-semibold px-1.5 py-1 leading-snug">
              GST paid by
              <br />
              Consigno(R)/ Consigne(E)/ (T)ransporter
            </div>
            <div className="w-16">
              <UnlimitedSearchMultiSelect
                ariaLabel="GST Paid By R E T"
                value={gstPaidByCode}
                onChange={(val) => {
                  const c = (val.trim().toUpperCase()[0] || 'E') as 'R' | 'E' | 'T';
                  const valid = c === 'R' || c === 'T' ? c : 'E';
                  setGstPaidByCode(valid);
                  setGstPaidBy(
                    valid === 'R' ? 'Consignor' : valid === 'T' ? 'Transporter' : 'Consignee'
                  );
                }}
                options={['R', 'E', 'T']}
                multiSelect={false}
                inputClassName={fpYnInput}
              />
            </div>
          </div>

          {/* Col 3: BROKER'S NAME + Value + Insurance Co/Policy/Date/Amt */}
          <div className="lg:col-span-4 space-y-1">
            <div className="grid grid-cols-12 gap-1.5">
              <div className="col-span-7">
                <div className={fpLabel}>BROKER&apos;S NAME</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="Broker Name"
                  value={brokerName}
                  onChange={onSelectBroker}
                  selectedValues={bMultiSelections.brokers || []}
                  onChangeSelectedValues={(vals) => setBMulti('brokers', vals)}
                  options={brokerMasterParties.map((b) => b.name)}
                  storageKey="drc_bilty_broker_opts"
                  uppercase
                  inputClassName={fpSelectInput}
                />
              </div>
              <div className="col-span-5">
                <div className={fpLabel}>Value</div>
                <input
                  type="number"
                  step="0.01"
                  value={valueOfGoods}
                  onChange={(e) => setValueOfGoods(e.target.value)}
                  className={`${fpInput} font-mono-num text-right`}
                />
              </div>
            </div>

            <div className="grid grid-cols-12 gap-1">
              <div className="col-span-3">
                <div className={fpLabel}>Insurance Co</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="Insurance Co"
                  value={insuranceCo}
                  onChange={setInsuranceCo}
                  selectedValues={bMultiSelections.insuranceCo || []}
                  onChangeSelectedValues={(vals) => setBMulti('insuranceCo', vals)}
                  options={historicalOptions.insCos}
                  storageKey="drc_bilty_insco_opts"
                  inputClassName={fpSelectInput}
                />
              </div>
              <div className="col-span-3">
                <div className={fpLabel}>Ins. Policy No</div>
                <UnlimitedSearchMultiSelect
                  ariaLabel="Insurance Policy No"
                  value={insurancePolicyNo}
                  onChange={setInsurancePolicyNo}
                  selectedValues={bMultiSelections.insurancePolicy || []}
                  onChangeSelectedValues={(vals) => setBMulti('insurancePolicy', vals)}
                  options={[]}
                  storageKey="drc_bilty_ins_policy_opts"
                  inputClassName={`${fpSelectInput} font-mono-num`}
                />
              </div>
              <div className="col-span-3">
                <div className={fpLabel}>Policy Date</div>
                <input
                  type="date"
                  value={insurancePolicyDate}
                  onChange={(e) => setInsurancePolicyDate(e.target.value)}
                  className={`${fpInput} font-mono-num`}
                />
              </div>
              <div className="col-span-3">
                <div className={fpLabel}>Insr. Amt</div>
                <input
                  type="number"
                  step="0.01"
                  value={insuranceAmount}
                  onChange={(e) => setInsuranceAmount(e.target.value)}
                  className={`${fpInput} font-mono-num text-right`}
                />
              </div>
            </div>
          </div>

          {/* Col 4: Risk taken by O/C/I */}
          <div className="lg:col-span-1 space-y-1">
            <div className="bg-[#5B604C] text-white text-[10px] font-semibold px-1.5 py-1 leading-snug">
              Risk taken by
              <br />
              (O)wner / (C)arrier / (I)nsured
            </div>
            <div className="w-12">
              <UnlimitedSearchMultiSelect
                ariaLabel="Risk Taken By O C I"
                value={riskTakenBy}
                onChange={(val) => {
                  const c = (val.trim().toUpperCase()[0] || 'O') as 'O' | 'C' | 'I';
                  setRiskTakenBy(c === 'C' || c === 'I' ? c : 'O');
                }}
                options={['O', 'C', 'I']}
                multiSelect={false}
                inputClassName={fpYnInput}
              />
            </div>
          </div>

          {/* Col 5: BILL ADJUSTMENT, DELIVERY DETAILS, Addl Details, Save (Y/N), Print /PDF (Y/N) */}
          <div className="lg:col-span-3 space-y-1">
            <div className="flex items-center gap-1">
              <span className={fpLabel}>BILL ADJUSTMENT :</span>
              <div className="flex-1 min-w-0">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Bill Adjustment"
                  value={billAdjustmentDetails}
                  onChange={setBillAdjustmentDetails}
                  selectedValues={bMultiSelections.billAdjustment || []}
                  onChangeSelectedValues={(vals) => setBMulti('billAdjustment', vals)}
                  options={historicalOptions.billAdj}
                  storageKey="drc_bilty_bill_adj_opts"
                  inputClassName={fpSelectInput}
                />
              </div>
            </div>
            <div className="flex items-center gap-1">
              <span className={fpLabel}>DELIVERY DETAILS :</span>
              <div className="flex-1 min-w-0">
                <UnlimitedSearchMultiSelect
                  ariaLabel="Delivery Details"
                  value={deliveryOffice}
                  onChange={(v) => {
                    setDeliveryOffice(v);
                    if (!deliverAt) setDeliverAt(v);
                  }}
                  selectedValues={bMultiSelections.deliveryDetails || []}
                  onChangeSelectedValues={(vals) => setBMulti('deliveryDetails', vals)}
                  options={deliveryPlaceOptions}
                  storageKey="drc_bilty_deliv_details_opts"
                  inputClassName={fpSelectInput}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
              <div className="flex items-center gap-1">
                <span className={fpLabel}>Addl Details</span>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Addl Details Y/N"
                    value={addlDetailsEnabled ? 'Y' : 'N'}
                    onChange={(v) => setAddlDetailsEnabled(v.trim().toUpperCase() === 'Y')}
                    options={['N', 'Y']}
                    multiSelect={false}
                    inputClassName={fpYnInput}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1">
                <span className={fpLabel}>Save (Y/N)</span>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Save Y/N"
                    value={bSaveCnYn}
                    onChange={(v) => setBSaveCnYn(v.trim().toUpperCase() === 'N' ? 'N' : 'Y')}
                    options={['Y', 'N']}
                    multiSelect={false}
                    inputClassName={fpYnInput}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1">
                <span className={fpLabel}>Print /PDF (Y/N):</span>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Print PDF Y/N"
                    value={printPdfYn}
                    onChange={(v) => setPrintPdfYn(v.trim().toUpperCase() === 'Y' ? 'Y' : 'N')}
                    options={['N', 'Y']}
                    multiSelect={false}
                    inputClassName={fpYnInput}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Mandatory Credit Days Bar + Collapsible Addl Details Panel (keeps ALL ERP Master & Geo/Multi Features Intact) */}
      <div className="bg-white/95 border border-[#5B604C] p-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-900">
            Mandatory Payment Credit Days *:
          </span>
          <div className="w-48">
            <SearchableSelect
              ariaLabel="Mandatory Payment Credit Days"
              value={creditDaysOption}
              onChange={setCreditDaysOption}
              options={[
                { value: '', label: '-- Select Credit Days --' },
                ...creditDayPresets.map((d) => ({ value: String(d), label: `${d} Days Credit` })),
                { value: 'custom', label: 'Custom Days...' },
              ]}
              buttonClassName={`!py-1 font-bold ${
                !resolvedCreditDays ? 'border-amber-500 text-amber-900' : 'border-emerald-500 text-emerald-900'
              }`}
            />
          </div>
          {creditDaysOption === 'custom' && (
            <input
              type="number"
              min={1}
              max={365}
              value={customCreditDays}
              onChange={(e) => setCustomCreditDays(e.target.value)}
              placeholder="Days"
              className="w-20 h-7 px-2 border border-blue-400 font-mono-num text-xs"
            />
          )}
        </div>
        <button
          type="button"
          onClick={() => setAddlDetailsEnabled(!addlDetailsEnabled)}
          className="px-2.5 py-1 bg-[#5B604C] hover:bg-black text-white font-bold text-[11px] cursor-pointer"
        >
          {addlDetailsEnabled ? 'Hide Addl Details (Geo / Owner / Driver / Kanta / EWB)' : 'Open Addl Details (Geo / Owner / Driver / Kanta / EWB)'}
        </button>
      </div>

      {addlDetailsEnabled && (
        <div className="bg-white border-2 border-[#5B604C] p-3 space-y-3 text-xs">
          {/* Geo State / District / PIN / Country Cascade */}
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 bg-blue-50/50 p-2 border border-blue-200">
            <div>
              <label className="block font-semibold mb-1">From State / GST</label>
              <EditableSearchSelect
                ariaLabel="From State or Country"
                value={fromState}
                onChange={(val) => {
                  setFromState(val);
                  setFromDistrict('');
                  const inf = inferGstStateCodeAndName({ state: val });
                  if (inf.code) setOriginGstStateCode(inf.code);
                }}
                options={stateOptions}
                onAddOption={(val) => addDropdownItem(ownerUid, company, 'states', val)}
              />
              <SearchableSelect
                ariaLabel="Origin GST State Code"
                value={originGstStateCode}
                onChange={setOriginGstStateCode}
                options={GST_STATE_CODE_OPTIONS.map((s) => ({ value: s.code, label: `GST ${s.label}` }))}
                buttonClassName="text-[10px] py-1 mt-1 font-mono-num"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">From District</label>
              <EditableSearchSelect
                ariaLabel="From District"
                value={fromDistrict}
                onChange={(val) => {
                  setFromDistrict(val);
                  if (val && (!fromCity || fromCity === 'KOLKATA')) {
                    setFromCity(val.split('(')[0].trim().toUpperCase());
                  }
                }}
                options={fromDistrictOptions}
                onAddOption={(val) =>
                  upsertDistrictItem(ownerUid, company, fromState, { type: 'add', value: val })
                }
              />
              <PinCountryInputs
                labelPrefix="From"
                pinCode={fromPinCode}
                country={fromCountry}
                onPinChange={setFromPinCode}
                onCountryChange={setFromCountry}
                compact
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Consignor PIN / Country</label>
              <PinCountryInputs
                labelPrefix="Consignor"
                pinCode={consignorPinCode}
                country={consignorCountry}
                onPinChange={setConsignorPinCode}
                onCountryChange={setConsignorCountry}
                compact
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">To State / GST</label>
              <EditableSearchSelect
                ariaLabel="To State or Country"
                value={toState}
                onChange={(val) => {
                  setToState(val);
                  setToDistrict('');
                  const inf = inferGstStateCodeAndName({ state: val });
                  if (inf.code) setDestGstStateCode(inf.code);
                }}
                options={stateOptions}
                onAddOption={(val) => addDropdownItem(ownerUid, company, 'states', val)}
              />
              <SearchableSelect
                ariaLabel="Destination GST State Code"
                value={destGstStateCode}
                onChange={setDestGstStateCode}
                options={GST_STATE_CODE_OPTIONS.map((s) => ({ value: s.code, label: `GST ${s.label}` }))}
                buttonClassName="text-[10px] py-1 mt-1 font-mono-num"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">To District</label>
              <EditableSearchSelect
                ariaLabel="To District"
                value={toDistrict}
                onChange={(val) => {
                  setToDistrict(val);
                  if (val) {
                    const nextCity = val.split('(')[0].trim().toUpperCase();
                    setToCity(nextCity);
                    applyRouteSmartAutoFill(billingPartyName || consignorName, nextCity);
                  }
                }}
                options={toDistrictOptions}
                onAddOption={(val) =>
                  upsertDistrictItem(ownerUid, company, toState, { type: 'add', value: val })
                }
              />
              <PinCountryInputs
                labelPrefix="To"
                pinCode={toPinCode}
                country={toCountry}
                onPinChange={setToPinCode}
                onCountryChange={setToCountry}
                compact
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Consignee PIN / Country</label>
              <PinCountryInputs
                labelPrefix="Consignee"
                pinCode={consigneePinCode}
                country={consigneeCountry}
                onPinChange={setConsigneePinCode}
                onCountryChange={setConsigneeCountry}
                compact
              />
            </div>
          </div>

          {/* Owner / Broker / Driver Extended Details & Multi-TDS */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="p-2 border border-slate-200 space-y-1.5">
              <label className="font-bold">Owner Name &amp; Multi-Owner</label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Owner Name"
                value={ownerName}
                onChange={onSelectOwner}
                options={ownerAndBrokerParties.map((p) => p.name)}
                storageKey="drc_bilty_owner_opts"
              />
              <MultiRoleEntitySelector
                roleLabel="Owner"
                compact
                mode={ownerMode}
                onModeChange={setOwnerMode}
                rows={additionalOwners}
                onChangeRows={setAdditionalOwners}
                primarySummary={{ name: ownerName, tdsRatePct: ownerTdsPct }}
                disabled={readOnly}
              />
            </div>
            <div className="p-2 border border-slate-200 space-y-1.5">
              <label className="font-bold">Broker Multi-Select &amp; TDS</label>
              <MultiRoleEntitySelector
                roleLabel="Broker"
                compact
                mode={brokerMode}
                onModeChange={setBrokerMode}
                rows={additionalBrokers}
                onChangeRows={setAdditionalBrokers}
                primarySummary={{ name: brokerName, tdsRatePct: brokerTdsPct }}
                disabled={readOnly}
              />
            </div>
            <div className="p-2 border border-slate-200 space-y-1.5">
              <label className="font-bold">Driver DL / Expiry / Mobile / Aadhaar</label>
              <div className="grid grid-cols-2 gap-1">
                <input
                  type="text"
                  value={driverDlNo}
                  onChange={(e) => setDriverDlNo(e.target.value.toUpperCase())}
                  placeholder="DL No"
                  className="px-2 py-1 border border-slate-300 font-mono-num uppercase"
                />
                <input
                  type="date"
                  value={driverDlExpiry}
                  onChange={(e) => setDriverDlExpiry(e.target.value)}
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
                <input
                  type="text"
                  value={driverMobile}
                  onChange={(e) => setDriverMobile(e.target.value)}
                  placeholder="Mobile"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
                <input
                  type="text"
                  value={driverAadhaarNo}
                  onChange={(e) => setDriverAadhaarNo(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="Aadhaar"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
              </div>
              <MultiRoleEntitySelector
                roleLabel="Driver"
                compact
                mode={hasMultiDriver || driverMode === 'M' ? 'M' : 'S'}
                onModeChange={(nextMode) => {
                  setDriverMode(nextMode);
                  setHasMultiDriver(nextMode === 'M');
                }}
                rows={extraDrivers}
                onChangeRows={(nr) =>
                  setExtraDrivers(
                    nr.map((r) => ({
                      name: r.name || '',
                      mobile: r.mobile || '',
                      dlNo: r.dlNo || '',
                      dlExpiry: r.dlExpiry || '',
                      aadhaarNo: r.aadhaarNo || '',
                      tdsRatePct: Number(r.tdsRatePct) || 0,
                    }))
                  )
                }
                primarySummary={{
                  name: driverName,
                  dlNo: driverDlNo,
                  dlExpiry: driverDlExpiry,
                  mobile: driverMobile,
                  tdsRatePct: driverTdsPct,
                }}
                disabled={readOnly}
              />
              {hasMultiDriver && (
                <MultiDriverRepeater rows={extraDrivers} onChange={setExtraDrivers} drivers={drivers} />
              )}
            </div>
          </div>

          {/* Multi-Invoice, EWB Part-B & Multi-Weight & Multi-Insurance & Kanta */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div className="p-2 border border-slate-200 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold">Multi-Invoice &amp; NIC Part-B EWB</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => downloadNicPartBJson(buildPayload(), company)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-700 text-white text-[10px] font-bold cursor-pointer"
                  >
                    <FileCode2 className="w-3 h-3" /> Part-B JSON
                  </button>
                  <a
                    href="https://ewaybillgst.gov.in"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-0.5 border border-blue-300 text-blue-800 text-[10px] font-bold"
                  >
                    NIC <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <input
                  type="text"
                  value={ewayPlace}
                  onChange={(e) => setEwayPlace(e.target.value)}
                  placeholder="EWB Place"
                  className="px-2 py-1 border border-slate-300"
                />
                <input
                  type="text"
                  value={ewayPinCode}
                  onChange={(e) => setEwayPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="EWB PIN"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
              </div>
              {(() => {
                const eff = resolveEffectiveEwbValidUpto(ewayBillValidUpto, ewbExtensions);
                if (!eff) return null;
                const st = getEwayBillExpiryState(eff);
                return (
                  <span className="inline-block px-1.5 py-0.5 bg-amber-100 text-amber-900 text-[10px] font-bold">
                    {st.label}
                  </span>
                );
              })()}
              {ewbTrackerMsg && <p className="text-[11px] text-emerald-700 font-bold">{ewbTrackerMsg}</p>}
              <MultiNoYesToggle
                label="Multi-Invoice"
                value={hasMultiTaxInv}
                onChange={(next) => {
                  setHasMultiTaxInv(next);
                  if (next && extraTaxInvoices.length === 0) {
                    setExtraTaxInvoices([{ no: '', date: taxInvDate || cnDate || todayISO(), value: 0 }]);
                  }
                }}
              />
              {hasMultiTaxInv && (
                <MultiInvoiceRepeater
                  rows={extraTaxInvoices}
                  onChange={setExtraTaxInvoices}
                  defaultDate={taxInvDate || cnDate}
                  primaryValue={Number(valueOfGoods) || 0}
                  onSyncTotalValue={(sum) => setValueOfGoods(String(sum))}
                />
              )}
            </div>

            <div className="p-2 border border-slate-200 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold">Multi-Weight, Multi-Insurance &amp; Kanta</span>
                <YesNoSelect
                  ariaLabel="Multi Kanta"
                  value={hasMultiKanta}
                  onChange={(next) => {
                    setHasMultiKanta(next);
                    if (next && kantaSlips.length === 0) {
                      setKantaSlips([{ slipNo: '', slipDate: cnDate || todayISO(), loadedWtMt: 0, unloadedWtMt: 0, shortageWtMt: 0 }]);
                    }
                  }}
                />
              </div>
              <div className="grid grid-cols-3 gap-1">
                <input
                  type="text"
                  value={kantaSlipNo}
                  onChange={(e) => setKantaSlipNo(e.target.value.toUpperCase())}
                  placeholder="Kanta Slip No"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
                <input
                  type="number"
                  step="0.001"
                  value={kantaLoadedWt}
                  onChange={(e) => setKantaLoadedWt(e.target.value)}
                  placeholder="Loaded MT"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
                <input
                  type="number"
                  step="0.001"
                  value={kantaUnloadedWt}
                  onChange={(e) => setKantaUnloadedWt(e.target.value)}
                  placeholder="Unloaded MT"
                  className="px-2 py-1 border border-slate-300 font-mono-num"
                />
              </div>
              <div className="text-[10px] font-bold text-emerald-800">
                Kanta Shortage:{' '}
                {computeKantaTotals({
                  primaryLoaded: Number(kantaLoadedWt) || 0,
                  primaryUnloaded: Number(kantaUnloadedWt) || 0,
                  hasMultiKanta,
                  slips: kantaSlips,
                }).totalShortageMt.toFixed(3)}{' '}
                MT
              </div>
              {hasMultiKanta && (
                <MultiKantaRepeater rows={kantaSlips} onChange={setKantaSlips} defaultDate={cnDate} />
              )}
              <div className="flex items-center gap-2 pt-1">
                <MultiNoYesToggle
                  label="Multi-Weight"
                  value={hasMultiWeight}
                  onChange={(n) => {
                    setHasMultiWeight(n);
                    if (n && multiWeights.length === 0) {
                      setMultiWeights([{ label: 'Lot 1', actualWeightKg: 0, grossWeightKg: 0, chargedWeightKg: 0 }]);
                    }
                  }}
                />
                <MultiNoYesToggle
                  label="Multi-Insurance"
                  value={hasMultiInsurance}
                  onChange={(n) => {
                    setHasMultiInsurance(n);
                    if (n && extraInsurances.length === 0) {
                      setExtraInsurances([{ policyNo: '', policyDate: todayISO(), amount: 0 }]);
                    }
                  }}
                />
              </div>
              {hasMultiWeight &&
                multiWeights.map((mw, idx) => (
                  <div key={idx} className="grid grid-cols-4 gap-1">
                    <input
                      type="text"
                      value={mw.label}
                      onChange={(e) =>
                        setMultiWeights((p) => p.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
                      }
                      className="px-1.5 py-0.5 border border-slate-300"
                    />
                    <input
                      type="number"
                      value={mw.actualWeightKg}
                      onChange={(e) =>
                        setMultiWeights((p) =>
                          p.map((x, i) => (i === idx ? { ...x, actualWeightKg: Number(e.target.value) || 0 } : x))
                        )
                      }
                      className="px-1.5 py-0.5 border border-slate-300 font-mono-num"
                    />
                    <input
                      type="number"
                      value={mw.chargedWeightKg}
                      onChange={(e) =>
                        setMultiWeights((p) =>
                          p.map((x, i) => (i === idx ? { ...x, chargedWeightKg: Number(e.target.value) || 0 } : x))
                        )
                      }
                      className="px-1.5 py-0.5 border border-slate-300 font-mono-num"
                    />
                    <button
                      type="button"
                      onClick={() => setMultiWeights((p) => p.filter((_, i) => i !== idx))}
                      className="text-red-600 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                ))}
              {hasMultiInsurance &&
                extraInsurances.map((ins, idx) => (
                  <div key={idx} className="grid grid-cols-4 gap-1">
                    <input
                      type="text"
                      value={ins.policyNo}
                      onChange={(e) =>
                        setExtraInsurances((p) =>
                          p.map((x, i) => (i === idx ? { ...x, policyNo: e.target.value } : x))
                        )
                      }
                      placeholder="Policy"
                      className="px-1.5 py-0.5 border border-slate-300"
                    />
                    <input
                      type="date"
                      value={ins.policyDate || ''}
                      onChange={(e) =>
                        setExtraInsurances((p) =>
                          p.map((x, i) => (i === idx ? { ...x, policyDate: e.target.value } : x))
                        )
                      }
                      className="px-1.5 py-0.5 border border-slate-300"
                    />
                    <input
                      type="number"
                      value={ins.amount}
                      onChange={(e) =>
                        setExtraInsurances((p) =>
                          p.map((x, i) => (i === idx ? { ...x, amount: Number(e.target.value) || 0 } : x))
                        )
                      }
                      className="px-1.5 py-0.5 border border-slate-300 font-mono-num"
                    />
                    <button
                      type="button"
                      onClick={() => setExtraInsurances((p) => p.filter((_, i) => i !== idx))}
                      className="text-red-600 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* BAND 1 (OLIVE): LORRY HIRE DETAILS — Exact Photo 2 Match */}
      <div className="pt-1 border-t border-[#6C661A] space-y-1.5">
        <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
          <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>CHALLAN DATE</span>
            <input
              type="date"
              value={lhChallanDate}
              onChange={(e) => setLhChallanDate(e.target.value)}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>CHLN NO</span>
            <div className="flex-1 min-w-0">
              <UnlimitedSearchMultiSelect
                ariaLabel="Lorry Hire Challan No"
                value={lhChallanNo}
                onChange={setLhChallanNo}
                selectedValues={bMultiSelections.lhChallanNo || []}
                onChangeSelectedValues={(vals) => setBMulti('lhChallanNo', vals)}
                options={historicalOptions.challans}
                storageKey="drc_bilty_lh_chln_opts"
                uppercase
                inputClassName={`${fpSelectInput} font-mono-num`}
              />
            </div>
          </div>
          <div className="col-span-2 lg:col-span-3 flex justify-center">
            <span className="bg-[#3B3E31] text-white font-extrabold underline px-3 py-0.5 text-sm tracking-wide">
              LORRY HIRE DETAILS
            </span>
          </div>
          <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>DETN FROM :</span>
            <input
              type="date"
              value={lhDetnFrom}
              onChange={(e) => {
                const nextFrom = e.target.value;
                setLhDetnFrom(nextFrom);
                if (nextFrom && lhDetnTo) {
                  const elapsed = Math.max(
                    0,
                    Math.round((new Date(lhDetnTo).getTime() - new Date(nextFrom).getTime()) / 86400000)
                  );
                  const chargeable = Math.max(0, elapsed - 2);
                  setLhDetnDays(String(chargeable));
                  const tot = Math.round(chargeable * (Number(lhDetnPerDay) || 0) * 100) / 100;
                  setLhDetnTotal(String(tot));
                  setLhDetention(String(tot));
                }
              }}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div className="col-span-1 lg:col-span-1 flex items-center gap-1">
            <span className={fpLabel}>TO:</span>
            <input
              type="date"
              value={lhDetnTo}
              onChange={(e) => {
                const nextTo = e.target.value;
                setLhDetnTo(nextTo);
                if (lhDetnFrom && nextTo) {
                  const elapsed = Math.max(
                    0,
                    Math.round((new Date(nextTo).getTime() - new Date(lhDetnFrom).getTime()) / 86400000)
                  );
                  const chargeable = Math.max(0, elapsed - 2);
                  setLhDetnDays(String(chargeable));
                  const tot = Math.round(chargeable * (Number(lhDetnPerDay) || 0) * 100) / 100;
                  setLhDetnTotal(String(tot));
                  setLhDetention(String(tot));
                }
              }}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div className="col-span-1 lg:col-span-2 grid grid-cols-3 gap-1 items-center">
            <div className="flex items-center gap-0.5">
              <span className={fpLabel}>Days</span>
              <input
                type="number"
                value={lhDetnDays}
                onChange={(e) => {
                  const d = e.target.value;
                  setLhDetnDays(d);
                  const tot = Math.round(Math.max(0, Number(d) || 0) * Math.max(0, Number(lhDetnPerDay) || 0) * 100) / 100;
                  setLhDetnTotal(String(tot));
                  setLhDetention(String(tot));
                }}
                className={`${fpInput} font-mono-num text-right`}
              />
            </div>
            <div className="flex items-center gap-0.5">
              <span className={fpLabel}>Detn/d</span>
              <input
                type="number"
                value={lhDetnPerDay}
                onChange={(e) => {
                  const p = e.target.value;
                  setLhDetnPerDay(p);
                  const tot = Math.round(Math.max(0, Number(lhDetnDays) || 0) * Math.max(0, Number(p) || 0) * 100) / 100;
                  setLhDetnTotal(String(tot));
                  setLhDetention(String(tot));
                }}
                className={`${fpInput} font-mono-num text-right`}
              />
            </div>
            <div>
              <input
                type="number"
                aria-label="Detn TOTAL"
                title="Detn TOTAL"
                value={lhDetnTotal}
                onChange={(e) => {
                  setLhDetnTotal(e.target.value);
                  setLhDetention(e.target.value);
                }}
                className={`${fpInput} font-mono-num text-right font-bold`}
              />
            </div>
          </div>
        </div>

        {/* Lorry Hire 15-Column Grid Row 1 */}
        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-[repeat(15,minmax(0,1fr))] gap-1">
          <div>
            <div className={fpLabel}>WEIGHT</div>
            <input
              type="number"
              step="0.001"
              value={lhWeight}
              onChange={(e) => {
                const w = e.target.value;
                setLhWeight(w);
                if (Number(lhRate) > 0 && Number(w) > 0) {
                  setCnHireGross(String(Math.round(Number(lhRate) * Number(w))));
                }
              }}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Rate</div>
            <input
              type="number"
              step="0.01"
              value={lhRate}
              onChange={(e) => {
                const r = e.target.value;
                setLhRate(r);
                if (Number(r) > 0 && Number(lhWeight) > 0) {
                  setCnHireGross(String(Math.round(Number(r) * Number(lhWeight))));
                }
              }}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Vehicle Freight</div>
            <input
              type="number"
              step="0.01"
              value={cnHireGross}
              onChange={(e) => setCnHireGross(e.target.value)}
              placeholder="0"
              className={`${fpInput} font-mono-num text-right font-bold`}
            />
          </div>
          <div>
            <div className={fpLabel}>Loading</div>
            <input
              type="number"
              step="0.01"
              value={lhLoading}
              onChange={(e) => setLhLoading(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>UNLOADING DT</div>
            <input
              type="date"
              value={lhUnloadingDate}
              onChange={(e) => setLhUnloadingDate(e.target.value)}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div>
            <div className={fpLabel}>KANTA PRK</div>
            <input
              type="number"
              step="0.01"
              value={lhKantaParking}
              onChange={(e) => setLhKantaParking(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>SHORTAGE</div>
            <input
              type="number"
              step="0.01"
              value={lhShortage}
              onChange={(e) => setLhShortage(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Detention</div>
            <input
              type="number"
              step="0.01"
              value={lhDetention}
              onChange={(e) => setLhDetention(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Total Freight</div>
            <input
              type="number"
              readOnly
              value={lhTotalFreightNum}
              className={`${fpInput} font-mono-num text-right font-extrabold`}
            />
          </div>
          <div>
            <div className={fpLabel}>Advance</div>
            <input
              type="number"
              step="0.01"
              value={primaryAdvAmt}
              onChange={(e) => {
                const amt = Number(e.target.value) || 0;
                setHireAdvances((prev) =>
                  prev.length > 0
                    ? prev.map((x, i) => (i === 0 ? { ...x, amount: amt } : x))
                    : [{ payeeType: 'Driver', accountName: '', holderName: '', advanceDate: cnDate, mode: 'NEFT', amount: amt }]
                );
              }}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>RCT CHLN DT</div>
            <input
              type="date"
              value={lhRctChlnDt}
              onChange={(e) => setLhRctChlnDt(e.target.value)}
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div>
            <div className={fpLabel}>TDS</div>
            <input
              type="number"
              step="0.01"
              value={lhTds}
              onChange={(e) => setLhTds(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Balance</div>
            <input
              type="number"
              readOnly
              value={lhComputedBalance}
              className={`${fpInput} font-mono-num text-right font-bold`}
            />
          </div>
          <div>
            <div className={fpLabel}>Balance Paid</div>
            <input
              type="number"
              step="0.01"
              value={lhBalancePaid}
              onChange={(e) => setLhBalancePaid(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>Extra Advance</div>
            <input
              type="number"
              step="0.01"
              value={lhExtraAdvance}
              onChange={(e) => setLhExtraAdvance(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
        </div>

        {/* Lorry Hire Row 2: Rate Mode, Unloading Amt, Descr, Advance Date, Multi ADV(Y/N), TOT, Extra Adv Date */}
        <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-center">
          <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>Rate Mode</span>
            <div className="flex-1 min-w-0">
              <UnlimitedSearchMultiSelect
                ariaLabel="Lorry Hire Rate Mode"
                value={lhRateMode}
                onChange={setLhRateMode}
                selectedValues={bMultiSelections.lhRateMode || []}
                onChangeSelectedValues={(vals) => setBMulti('lhRateMode', vals)}
                options={['WEIGHT', ...rateModeOptions]}
                storageKey="drc_bilty_lh_rmode_opts"
                inputClassName={fpSelectInput}
              />
            </div>
          </div>
          <div className="col-span-1 lg:col-span-1">
            <input
              type="number"
              step="0.01"
              aria-label="Lorry Hire Unloading Amount"
              value={lhUnloadingAmt}
              onChange={(e) => setLhUnloadingAmt(e.target.value)}
              placeholder="Unloading"
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div className="col-span-2 lg:col-span-3 flex items-center gap-1">
            <span className={fpLabel}>Descr.</span>
            <div className="flex-1 min-w-0">
              <UnlimitedSearchMultiSelect
                ariaLabel="Lorry Hire Description"
                value={lhDescr}
                onChange={setLhDescr}
                selectedValues={bMultiSelections.lhDescr || []}
                onChangeSelectedValues={(vals) => setBMulti('lhDescr', vals)}
                options={COMMON_REMARK_PRESETS}
                storageKey="drc_bilty_lh_descr_opts"
                inputClassName={fpSelectInput}
              />
            </div>
          </div>
          <div className="col-span-1 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>Adv Dt</span>
            <input
              type="date"
              value={hireAdvances[0]?.advanceDate || ''}
              onChange={(e) =>
                setHireAdvances((prev) =>
                  prev.map((x, i) => (i === 0 ? { ...x, advanceDate: e.target.value } : x))
                )
              }
              className={`${fpInput} font-mono-num`}
            />
          </div>
          <div className="col-span-1 lg:col-span-1 flex items-center gap-1">
            <span className={fpLabel}>Multi ADV(Y/N):</span>
            <div className="w-10 shrink-0">
              <UnlimitedSearchMultiSelect
                ariaLabel="Multi ADV Y/N"
                value={hasMultiAdvance ? 'Y' : 'N'}
                onChange={(v) => {
                  const next = v.trim().toUpperCase() === 'Y';
                  setHasMultiAdvance(next);
                  if (next && hireAdvances.length < 2) {
                    setHireAdvances((p) => [
                      ...p,
                      {
                        payeeType: 'Driver',
                        accountName: '',
                        holderName: '',
                        bankName: '',
                        bankAccountNo: '',
                        bankIfsc: '',
                        upiId: '',
                        refNo: '',
                        advanceDate: cnDate || todayISO(),
                        mode: 'NEFT',
                        amount: 0,
                      },
                    ]);
                  }
                }}
                options={['N', 'Y']}
                multiSelect={false}
                inputClassName={fpYnInput}
              />
            </div>
          </div>
          <div className="col-span-1 lg:col-span-1 flex items-center gap-1">
            <span className={fpLabel}>TOT</span>
            <input
              type="number"
              value={lhTotExtra}
              onChange={(e) => setLhTotExtra(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div className="col-span-2 lg:col-span-2 flex items-center gap-1">
            <span className={fpLabel}>Ex.Adv Dt</span>
            <input
              type="date"
              value={lhExtraAdvanceDate}
              onChange={(e) => setLhExtraAdvanceDate(e.target.value)}
              className={`${fpInput} font-mono-num`}
            />
          </div>
        </div>

        {/* Multi-Advance Repeater when Multi ADV = Y */}
        {hasMultiAdvance && (
          <div className="bg-white/95 border border-[#5B604C] p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-amber-950 text-[11px]">
                Multi-Advance Payee Split (Total Paid: ₹ {formatINR(totalHireAdvPaid)})
              </span>
              <button
                type="button"
                onClick={() =>
                  setHireAdvances((p) => [
                    ...p,
                    {
                      payeeType: 'Driver',
                      accountName: '',
                      holderName: '',
                      bankName: '',
                      bankAccountNo: '',
                      bankIfsc: '',
                      upiId: '',
                      refNo: '',
                      advanceDate: cnDate || todayISO(),
                      mode: 'NEFT',
                      amount: 0,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-600 text-white text-[10px] font-bold cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add Advance
              </button>
            </div>
            {hireAdvances.map((adv, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-1 items-center">
                <input
                  type="date"
                  value={adv.advanceDate || cnDate}
                  onChange={(e) =>
                    setHireAdvances((p) =>
                      p.map((x, i) => (i === idx ? { ...x, advanceDate: e.target.value } : x))
                    )
                  }
                  className="col-span-2 px-1.5 py-0.5 border border-slate-300 font-mono-num text-[11px]"
                />
                <div className="col-span-2">
                  <SearchableSelect
                    ariaLabel={`Adv ${idx + 1} Payee Type`}
                    value={adv.payeeType || 'Driver'}
                    onChange={(val) =>
                      setHireAdvances((p) =>
                        p.map((x, i) =>
                          i === idx ? { ...x, payeeType: (val as LorryAdvanceRow['payeeType']) || 'Driver' } : x
                        )
                      )
                    }
                    options={[
                      { value: 'Driver', label: 'Driver' },
                      { value: 'Lorry Owner', label: 'Lorry Owner' },
                      { value: 'Broker', label: 'Broker' },
                    ]}
                    buttonClassName="!py-0.5 !text-[11px]"
                  />
                </div>
                <div className="col-span-3">
                  <UnlimitedSearchMultiSelect
                    ariaLabel={`Adv ${idx + 1} Holder`}
                    value={adv.holderName || ''}
                    onChange={(val) =>
                      setHireAdvances((p) =>
                        p.map((x, i) => (i === idx ? { ...x, holderName: val, accountName: val } : x))
                      )
                    }
                    options={[
                      ...drivers.map((d) => d.name),
                      ...ownerAndBrokerParties.map((o) => o.name),
                      ...brokerMasterParties.map((b) => b.name),
                    ]}
                    inputClassName="!py-0.5 !text-[11px]"
                  />
                </div>
                <div className="col-span-2">
                  <SearchableSelect
                    ariaLabel={`Adv ${idx + 1} Mode`}
                    value={adv.mode || 'NEFT'}
                    onChange={(val) =>
                      setHireAdvances((p) => p.map((x, i) => (i === idx ? { ...x, mode: val || 'NEFT' } : x)))
                    }
                    options={paymentModeOptions.map((m) => ({ value: m, label: m }))}
                    buttonClassName="!py-0.5 !text-[11px]"
                  />
                </div>
                <input
                  type="number"
                  step="0.01"
                  value={adv.amount || 0}
                  onChange={(e) =>
                    setHireAdvances((p) =>
                      p.map((x, i) => (i === idx ? { ...x, amount: Number(e.target.value) || 0 } : x))
                    )
                  }
                  className="col-span-2 px-1.5 py-0.5 border border-slate-300 font-mono-num text-right text-[11px]"
                />
                {hireAdvances.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setHireAdvances((p) => p.filter((_, i) => i !== idx))}
                    className="col-span-1 text-red-600 cursor-pointer flex justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Lorry Hire Remarks */}
        <div className="flex items-center gap-1.5">
          <span className={fpLabel}>Remarks</span>
          <input
            type="text"
            value={lhRemarks}
            onChange={(e) => setLhRemarks(e.target.value)}
            placeholder="Lorry hire / challan remarks..."
            className={fpInput}
          />
        </div>
      </div>

      {/* BAND 2 (OLIVE): STAFF DETAILS — Exact Photo 2 Match */}
      <div className="pt-1 border-t border-[#6C661A] space-y-1">
        <div className="flex justify-center">
          <span className="bg-[#3B3E31] text-white font-extrabold underline px-3 py-0.5 text-sm tracking-wide">
            STAFF DETAILS
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-start">
          <div className="lg:col-span-1">
            <div className={fpLabel}>RUPEES</div>
            <input
              type="number"
              step="0.01"
              value={staffRupees}
              onChange={(e) => setStaffRupees(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div className="lg:col-span-1">
            <div className={fpLabel}>CHALLAN AMT</div>
            <input
              type="number"
              step="0.01"
              value={staffChallanAmt}
              onChange={(e) => setStaffChallanAmt(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div className="lg:col-span-1">
            <div className={fpLabel}>TRAVELLING</div>
            <input
              type="text"
              value={staffTravelling}
              onChange={(e) => setStaffTravelling(e.target.value)}
              className={fpInput}
            />
          </div>
          <div className="lg:col-span-2">
            <div className={fpLabel}>MISCELLANEOUS</div>
            <input
              type="text"
              value={staffMisc}
              onChange={(e) => setStaffMisc(e.target.value)}
              className={fpInput}
            />
          </div>
          <div className="lg:col-span-1">
            <div className={fpLabel}>WHEELS</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Wheels"
              value={staffWheels}
              onChange={setStaffWheels}
              selectedValues={bMultiSelections.wheels || []}
              onChangeSelectedValues={(vals) => setBMulti('wheels', vals)}
              options={historicalOptions.wheels}
              storageKey="drc_bilty_wheels_opts"
              inputClassName={fpSelectInput}
            />
          </div>
          <div className="lg:col-span-2">
            <div className={fpLabel}>NAME OF STAFF</div>
            <UnlimitedSearchMultiSelect
              ariaLabel="Name of Staff"
              value={staffNameField}
              onChange={setStaffNameField}
              selectedValues={bMultiSelections.staffName || []}
              onChangeSelectedValues={(vals) => setBMulti('staffName', vals)}
              options={historicalOptions.staffNames}
              storageKey="drc_bilty_staff_opts"
              uppercase
              inputClassName={fpSelectInput}
            />
          </div>
          <div className="lg:col-span-4 grid grid-cols-3 gap-1">
            <div className="space-y-0.5">
              <div className={fpLabel}>ADVANCE DATE</div>
              <input
                type="number"
                step="0.01"
                value={staffAdvAmt}
                onChange={(e) => setStaffAdvAmt(e.target.value)}
                className={`${fpInput} font-mono-num text-right`}
              />
              <input
                type="date"
                value={staffAdvDate}
                onChange={(e) => setStaffAdvDate(e.target.value)}
                className={`${fpInput} font-mono-num`}
              />
            </div>
            <div className="space-y-0.5">
              <div className={fpLabel}>PAID DATE</div>
              <input
                type="number"
                step="0.01"
                value={staffPaidAmt}
                onChange={(e) => setStaffPaidAmt(e.target.value)}
                className={`${fpInput} font-mono-num text-right`}
              />
              <input
                type="date"
                value={staffPaidDate}
                onChange={(e) => setStaffPaidDate(e.target.value)}
                className={`${fpInput} font-mono-num`}
              />
            </div>
            <div className="space-y-0.5">
              <div className={fpLabel}>BALANCE DATE</div>
              <input
                type="number"
                step="0.01"
                value={staffBalAmt}
                onChange={(e) => setStaffBalAmt(e.target.value)}
                className={`${fpInput} font-mono-num text-right`}
              />
              <input
                type="date"
                value={staffBalDate}
                onChange={(e) => setStaffBalDate(e.target.value)}
                className={`${fpInput} font-mono-num`}
              />
            </div>
          </div>
        </div>
      </div>

      {/* BAND 3 (OLIVE): BILL DETAILS (PARTY) + 12-SLOT CHEQUE PAY STRIP — Exact Photo 2 Match */}
      <div className="pt-1 border-t border-[#6C661A] space-y-1.5">
        <div className="flex justify-center">
          <span className="bg-[#3B3E31] text-white font-extrabold underline px-3 py-0.5 text-sm tracking-wide">
            BILL DETAILS (PARTY)
          </span>
        </div>

        {/* Party Billing Charges Row */}
        <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 items-start">
          <div>
            <div className={fpLabel}>INSR CHRGS</div>
            <input
              type="number"
              step="0.01"
              value={bpInsrChrgs}
              onChange={(e) => setBpInsrChrgs(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>COLL CHRGS</div>
            <input
              type="number"
              step="0.01"
              value={bpCollChrgs}
              onChange={(e) => setBpCollChrgs(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>LOADING</div>
            <input
              type="number"
              step="0.01"
              value={loadingCharge}
              onChange={(e) => setLoadingCharge(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>UNLOADING</div>
            <input
              type="number"
              step="0.01"
              value={unloadingCharge}
              onChange={(e) => setUnloadingCharge(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>SURCHARGE</div>
            <input
              type="number"
              step="0.01"
              value={bpSurcharge}
              onChange={(e) => setBpSurcharge(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>DETENTION</div>
            <input
              type="number"
              step="0.01"
              value={bpDetention}
              onChange={(e) => setBpDetention(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>ST CHARGES</div>
            <input
              type="number"
              step="0.01"
              value={sttCharge}
              onChange={(e) => setSttCharge(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>FUMIGATION</div>
            <input
              type="number"
              step="0.01"
              value={bpFumigation}
              onChange={(e) => setBpFumigation(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>EXTRA CHGS</div>
            <input
              type="number"
              step="0.01"
              value={otherCharge}
              onChange={(e) => setOtherCharge(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
          </div>
          <div>
            <div className={fpLabel}>BILL AMOUNT</div>
            <input
              type="number"
              readOnly
              value={bpBillAmountNum}
              className={`${fpInput} font-mono-num text-right font-extrabold`}
            />
          </div>
          <div className="col-span-2 space-y-0.5">
            <div className={fpLabel}>ADVANCE</div>
            <input
              type="number"
              step="0.01"
              value={bpAdvanceAmt}
              onChange={(e) => setBpAdvanceAmt(e.target.value)}
              className={`${fpInput} font-mono-num text-right`}
            />
            <div className="grid grid-cols-12 gap-1 items-center">
              <span className="col-span-6 bg-[#E2BDC2] text-slate-900 font-bold text-[9px] px-1 py-0.5 whitespace-nowrap">
                CHEQUE DATE =&gt;
              </span>
              <input
                type="date"
                value={bpChequeDate}
                onChange={(e) => setBpChequeDate(e.target.value)}
                className={`col-span-6 ${fpInput} font-mono-num text-[10px]`}
              />
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <span className="col-span-6 bg-[#E2BDC2] text-slate-900 font-bold text-[9px] px-1 py-0.5 whitespace-nowrap">
                CHEQUE NO =&gt;
              </span>
              <input
                type="text"
                value={bpChequeNo}
                onChange={(e) => setBpChequeNo(e.target.value)}
                className={`col-span-6 ${fpInput} font-mono-num text-[10px]`}
              />
            </div>
          </div>
        </div>

        {/* 12-Slot Cheque Payment Strip (PAY 1 .. PAY 12 + PAYMENT DUE / ADV EX DATE / TDS / SAVE Y/N) */}
        <div className="overflow-x-auto">
          <div className="min-w-[1080px] grid grid-cols-[repeat(16,minmax(0,1fr))] gap-1 items-start">
            {bpPaySlots.map((slot, idx) => (
              <div key={idx} className="space-y-0.5">
                <div className="bg-[#5B604C] text-white text-[9px] font-bold px-1 py-0.5 leading-tight">
                  PAY {idx + 1}
                  <br />
                  DATE
                  <br />
                  CHEQUE
                </div>
                <input
                  type="number"
                  step="0.01"
                  value={slot.amount}
                  onChange={(e) =>
                    setBpPaySlots((prev) =>
                      prev.map((s, i) => (i === idx ? { ...s, amount: e.target.value } : s))
                    )
                  }
                  className={`${fpInput} !h-5 font-mono-num text-right text-[10px]`}
                />
                <input
                  type="date"
                  value={slot.date}
                  onChange={(e) =>
                    setBpPaySlots((prev) =>
                      prev.map((s, i) => (i === idx ? { ...s, date: e.target.value } : s))
                    )
                  }
                  className={`${fpInput} !h-5 font-mono-num text-[9px]`}
                />
                <input
                  type="text"
                  value={slot.chequeNo}
                  onChange={(e) =>
                    setBpPaySlots((prev) =>
                      prev.map((s, i) => (i === idx ? { ...s, chequeNo: e.target.value } : s))
                    )
                  }
                  placeholder="Chq"
                  className={`${fpInput} !h-5 font-mono-num text-[10px]`}
                />
              </div>
            ))}

            {/* Right Summary Columns beside PAY 12 */}
            <div className="space-y-0.5">
              <div className="bg-[#5B604C] text-white text-[9px] font-bold px-1 py-0.5 leading-tight">
                PAYMENT
                <br />
                DUE
              </div>
              <input
                type="text"
                readOnly
                value={bpPaymentDueNum.toFixed(2)}
                className={`${fpInput} !h-5 font-mono-num text-right font-bold text-[10px]`}
              />
            </div>

            <div className="space-y-0.5">
              <div className="bg-[#5B604C] text-white text-[9px] font-bold px-1 py-0.5 leading-tight">
                ADV EX
                <br />
                DATE
              </div>
              <input
                type="number"
                step="0.01"
                value={bpAdvExAmt}
                onChange={(e) => setBpAdvExAmt(e.target.value)}
                className={`${fpInput} !h-5 font-mono-num text-right text-[10px]`}
              />
              <input
                type="date"
                value={bpAdvExDate}
                onChange={(e) => setBpAdvExDate(e.target.value)}
                className={`${fpInput} !h-5 font-mono-num text-[9px]`}
              />
            </div>

            <div className="space-y-0.5">
              <div className="bg-[#5B604C] text-white text-[9px] font-bold px-1 py-0.5 leading-tight">
                TDS
              </div>
              <input
                type="number"
                step="0.01"
                value={bpTdsAmt}
                onChange={(e) => setBpTdsAmt(e.target.value)}
                className={`${fpInput} !h-5 font-mono-num text-right text-[10px]`}
              />
            </div>

            <div className="space-y-0.5">
              <div className="bg-[#5B604C] text-white text-[9px] font-bold px-1 py-0.5 leading-tight">
                SAVE
                <br />
                Y/N
              </div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Bottom Save Y/N"
                value={bSaveCnYn}
                onChange={(v) => setBSaveCnYn(v.trim().toUpperCase() === 'N' ? 'N' : 'Y')}
                options={['Y', 'N']}
                multiSelect={false}
                inputClassName={`${fpYnInput} !h-5`}
              />
            </div>
          </div>
          <div className="min-w-[1080px] flex justify-end mt-1">
            <span className="bg-[#E2BDC2] text-slate-900 font-bold text-[10px] px-3 py-0.5">
              &lt;== CHEQUE NUMBERS
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
