import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileText,
  Lock,
  Mail,
  MessageSquare,
  Plus,
  Printer,
  RotateCcw,
  Save,
  ScanLine,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  Unlock,
  Upload,
  Usb,
  UserCheck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import {
  BankReceiptRecord,
  CompanySettings,
  ConsignmentNote,
  DEFAULT_COMPANY_SETTINGS,
  Driver,
  DriveFolderName,
  Invoice,
  LorryHire,
  MultiRoleEntityRow,
  Party,
  StaffCommissionEntry,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import {
  daysUntilDate,
  formatDateDDMMYYYY,
  formatINR,
  makeSafeDocId,
  matchesMasterFinancialYear,
  normalizeFyLabel,
  todayISO,
} from '../lib/formatters';
import { bulkUpsertDocuments, removeDocument, upsertDocument } from '../lib/firestoreStore';
import { scanPartiesForContactIssues, validateAndNormalizeContact } from '../lib/selfHealing';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';
import {
  GST_STATE_CODE_OPTIONS,
  inferGstStateCodeAndName,
  validateIndianGstin,
} from '../lib/gstinValidator';
import { GstinInputField } from './GstinInputField';
import {
  analyzeAndSeparateMisclassifiedParties,
  filterStrictBrokers,
  filterStrictDrivers,
  filterStrictTruckOwners,
  isBillingCustomerType,
} from '../lib/partySeparation';
import {
  downloadPdfDirect,
  GeneratedPdfResult,
  generateEntityKycPDF,
  generateFoxproStatementPDF,
  printPdfDirect,
} from '../lib/pdfEngine';
import { sharePdfDirect } from '../lib/shareUtils';
import { extractKycFieldsFromDocument } from '../lib/ocrEngine';
import {
  applyScanner300DpiAutoCropAndFilter,
  connectUsbScannerFolder,
  isFileSystemDirectorySupported,
  ScannerFilterMode,
  startUsbScannerFolderWatcher,
  UsbScannerWatcherHandle,
} from '../lib/usbScannerWatch';
import { useDebouncedValue } from '../hooks/useDebounce';
import { PaginatedDataTable, TableColumn } from './PaginatedDataTable';
import { SearchableSelect } from './SearchableSelect';
import { EditableSearchSelect } from './EditableSearchSelect';
import { UnlimitedSearchMultiSelect } from './UnlimitedSearchMultiSelect';
import {
  EntityQuickPreviewCard,
  extractCityFromAddress,
  formatDriverDetailsLine,
  formatPartyDetailsLine,
  formatVehicleDetailsLine,
  RichEntityPicker,
} from './RichEntityPicker';
import {
  VEHICLE_COLOR_OPTIONS,
  VEHICLE_MAKE_OPTIONS,
  addDropdownItem,
  deleteDropdownItem,
  editDropdownItem,
  getEffectiveDropdownList,
} from '../lib/dropdownMasterStore';
import { SupportedCountry } from '../lib/postalPinLookup';
import { PinCountryInputs, useAutoPinLookup } from './CityPinCountryAutoFill';
import { CameraPodQrScannerModal } from './CameraPodQrScannerModal';
import { dataUrlToFile } from '../lib/cameraHelper';
import { computeTallyRoleLedger, LedgerRoleType, TallyLedgerStatement } from '../lib/tallyLedgerEngine';
import { MultiRoleEntitySelector } from './MultiRoleEntitySelector';
import { compareDocNumbersNaturally } from '../lib/dedupeAndSort';
import {
  countMasterEntityReferences,
  validateBrokerMasterInput,
  validateDriverMasterInput,
  validateOwnerMasterInput,
  validatePartyMasterInput,
  validateVehicleMasterInput,
} from '../lib/masterValidation';

export type MasterTabId = 'parties' | 'owners' | 'brokers' | 'vehicles' | 'drivers';
type KycEntityRole = 'Lorry Owner' | 'Broker' | 'Vehicle' | 'Driver';

interface MasterModuleProps {
  ownerUid: string;
  readOnly?: boolean;
  activeFy?: string;
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  invoices?: Invoice[];
  consignments?: ConsignmentNote[];
  lorryHires?: LorryHire[];
  transactions?: TransactionRecord[];
  bankReceipts?: BankReceiptRecord[];
  staffCommissions?: StaffCommissionEntry[];
  company?: CompanySettings;
  initialTab?: MasterTabId;
  dedicatedSheet?: boolean;
  onShowAllSheets?: () => void;
  initialEditParty?: Party | null;
  onClearInitialEditParty?: () => void;
  onOpenPodScanner?: () => void;
  onPreviewPdf?: (pdf: GeneratedPdfResult, folder: DriveFolderName) => void;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

const renderExpiryStatus = (dateStr?: string, label?: string) => {
  const days = daysUntilDate(dateStr);
  if (days === null) return <span className="text-slate-400">-</span>;
  if (days < 0) {
    return (
      <span className="text-red-700 font-bold inline-flex items-center gap-1">
        <AlertTriangle className="w-3 h-3" />
        {label ? `${label}: ` : ''}Expired ({formatDateDDMMYYYY(dateStr)})
      </span>
    );
  }
  if (days <= 15) {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 font-extrabold">
        <AlertTriangle className="w-3 h-3 text-amber-700" />
        {label ? `${label}: ` : ''}15d Alert ({days}d)
      </span>
    );
  }
  if (days <= 30) {
    return (
      <span className="text-amber-700 font-semibold">
        {label ? `${label}: ` : ''}Due in {days}d
      </span>
    );
  }
  return (
    <span className="text-emerald-700 inline-flex items-center gap-1">
      <CheckCircle2 className="w-3 h-3" />
      {formatDateDDMMYYYY(dateStr)}
    </span>
  );
};

const MasterModuleInner: React.FC<MasterModuleProps> = ({
  ownerUid,
  readOnly = false,
  activeFy = 'FY 2026-27',
  parties,
  vehicles,
  drivers,
  invoices = [],
  consignments = [],
  lorryHires = [],
  transactions = [],
  bankReceipts = [],
  staffCommissions = [],
  company,
  initialTab = 'parties',
  dedicatedSheet = false,
  onShowAllSheets,
  initialEditParty = null,
  onClearInitialEditParty,
  onOpenPodScanner,
  onPreviewPdf,
  onShowConfirm,
}) => {
  const [tab, setTab] = useState<MasterTabId>(initialTab);
  const [search, setSearch] = useState('');
  const savedListRef = useRef<HTMLDivElement | null>(null);
  const [scanStudioOpen, setScanStudioOpen] = useState(false);
  const [scanStudioRole, setScanStudioRole] = useState<'Party' | KycEntityRole>('Party');
  const debouncedSearch = useDebouncedValue(search, 200);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [cleaningParties, setCleaningParties] = useState(false);

  const effectiveCompany: CompanySettings = useMemo(
    () =>
      company || {
        ...DEFAULT_COMPANY_SETTINGS,
        ownerUid,
      },
    [company, ownerUid]
  );

  const effectiveBankNames = useMemo(
    () => getEffectiveDropdownList(effectiveCompany, 'bankNames'),
    [effectiveCompany]
  );
  const effectiveVehicleBodyTypes = useMemo(
    () => getEffectiveDropdownList(effectiveCompany, 'vehicleBodyTypes'),
    [effectiveCompany]
  );

  // Top Picker selection states across all 5 tabs
  const [pickerPartyId, setPickerPartyId] = useState<string>('');
  const [pickerPartyText, setPickerPartyText] = useState<string>('');
  const [partyFilterMode, setPartyFilterMode] = useState<'customers' | 'all'>('customers');

  const [pickerOwnerId, setPickerOwnerId] = useState<string>('');
  const [pickerOwnerText, setPickerOwnerText] = useState<string>('');

  const [pickerBrokerId, setPickerBrokerId] = useState<string>('');
  const [pickerBrokerText, setPickerBrokerText] = useState<string>('');

  const [pickerVehicleId, setPickerVehicleId] = useState<string>('');
  const [pickerVehicleText, setPickerVehicleText] = useState<string>('');

  const [pickerDriverId, setPickerDriverId] = useState<string>('');
  const [pickerDriverText, setPickerDriverText] = useState<string>('');

  // General Party form + Inline Edit state
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [pCode, setPCode] = useState('');
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState<Party['partyType']>('Customer');
  const [pAddr, setPAddr] = useState('');
  const [pCity, setPCity] = useState('');
  const [pPinCode, setPPinCode] = useState('');
  const [pCountry, setPCountry] = useState<SupportedCountry>('India');
  const [pStateCode, setPStateCode] = useState('19');
  const [pStateName, setPStateName] = useState('West Bengal');
  const [pGstin, setPGstin] = useState('');
  const [pPan, setPPan] = useState('');
  const [pPhone, setPPhone] = useState('');
  const [pEmail, setPEmail] = useState('');
  const [pContactPerson, setPContactPerson] = useState('');
  const [pPreferredChannel, setPPreferredChannel] = useState<'WhatsApp Only' | 'Email Only' | 'Both'>('WhatsApp Only');
  const [pContactWarn, setPContactWarn] = useState<string | null>(null);
  const [pOpening, setPOpening] = useState('0');
  const [pBalType, setPBalType] = useState<'Dr' | 'Cr'>('Dr');

  const [blockLocks, setBlockLocks] = useState<Record<'owners' | 'brokers' | 'vehicles' | 'drivers', boolean>>(() => {
    const locked = Boolean(effectiveCompany.autoLockMasterBlocks);
    return { owners: locked, brokers: locked, vehicles: locked, drivers: locked };
  });

  const contactHealth = useMemo(() => scanPartiesForContactIssues(parties), [parties]);

  // Lorry Owner form + Inline Edit state
  const [editingOwnerId, setEditingOwnerId] = useState<string | null>(null);
  const [oName, setOName] = useState('');
  const [oTransportName, setOTransportName] = useState('');
  const [oFirstOwner, setOFirstOwner] = useState('');
  const [oSecondOwner, setOSecondOwner] = useState('');
  const [oDeedNo, setODeedNo] = useState('');
  const [oDeedDate, setODeedDate] = useState('');
  const [oAdditionalOwners, setOAdditionalOwners] = useState<Array<{
    ownerName: string;
    deedNo: string;
    deedDate: string;
    pan: string;
    phone: string;
    aadhaarNo?: string;
    bankName?: string;
    bankAccountNo?: string;
    bankIfsc?: string;
    tdsRatePct?: number;
  }>>([]);
  const [oMode, setOMode] = useState<'S' | 'M'>('S');
  const [oTdsPct, setOTdsPct] = useState('0');
  const [oPhone, setOPhone] = useState('');
  const [oAddr, setOAddr] = useState('');
  const [oPinCode, setOPinCode] = useState('');
  const [oCountry, setOCountry] = useState<SupportedCountry>('India');
  const [oAadhaar, setOAadhaar] = useState('');
  const [oPan, setOPan] = useState('');
  const [oGstin, setOGstin] = useState('');
  const [oBankName, setOBankName] = useState('');
  const [oBankAddress, setOBankAddress] = useState('');
  const [oBankAcc, setOBankAcc] = useState('');
  const [oBankIfsc, setOBankIfsc] = useState('');
  const [oVoterId, setOVoterId] = useState('');
  const [oEditName, setOEditName] = useState('');
  const [oSaveYn, setOSaveYn] = useState<'Y' | 'N'>('Y');
  const [oShowOtherDetails, setOShowOtherDetails] = useState(false);
  const [oMultiSelections, setOMultiSelections] = useState<Record<string, string[]>>({});
  const [oOpening, setOOpening] = useState('0');

  // Broker form + Inline Edit state
  const [editingBrokerId, setEditingBrokerId] = useState<string | null>(null);
  const [bName, setBName] = useState('');
  const [bTransportName, setBTransportName] = useState('');
  const [bMode, setBMode] = useState<'S' | 'M'>('S');
  const [bTdsPct, setBTdsPct] = useState('0');
  const [bAdditionalBrokers, setBAdditionalBrokers] = useState<MultiRoleEntityRow[]>([]);
  const [bPhone, setBPhone] = useState('');
  const [bAddr, setBAddr] = useState('');
  const [bPinCode, setBPinCode] = useState('');
  const [bCountry, setBCountry] = useState<SupportedCountry>('India');
  const [bGstin, setBGstin] = useState('');
  const [bTradeLicense, setBTradeLicense] = useState('');
  const [bAadhaar, setBAadhaar] = useState('');
  const [bPan, setBPan] = useState('');
  const [bBankName, setBBankName] = useState('');
  const [bBankAddress, setBBankAddress] = useState('');
  const [bBankAcc, setBBankAcc] = useState('');
  const [bBankIfsc, setBBankIfsc] = useState('');
  const [bVoterId, setBVoterId] = useState('');
  const [bContactPerson, setBContactPerson] = useState('');
  const [bEditName, setBEditName] = useState('');
  const [bSaveYn, setBSaveYn] = useState<'Y' | 'N'>('Y');
  const [bShowOtherDetails, setBShowOtherDetails] = useState(false);
  const [bMultiSelections, setBMultiSelections] = useState<Record<string, string[]>>({});
  const [bOpening, setBOpening] = useState('0');

  // Vehicle (Lorry Register) form + Inline Edit state
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const [vTruck, setVTruck] = useState('');
  const [vMake, setVMake] = useState('');
  const [vBodyType, setVBodyType] = useState('');
  const [vColor, setVColor] = useState('');
  const [vType, setVType] = useState('22 FT Open Trailer');
  const [vOwner, setVOwner] = useState('');
  const [vPhone, setVPhone] = useState('');
  const [vEngine, setVEngine] = useState('');
  const [vChassis, setVChassis] = useState('');
  const [vFit, setVFit] = useState('');
  const [vIns, setVIns] = useState('');
  const [vPermit, setVPermit] = useState('');
  const [vNatPermit, setVNatPermit] = useState('');
  const [vRc, setVRc] = useState('');
  const [vRoadTax, setVRoadTax] = useState('');
  const [vPuc, setVPuc] = useState('');
  const [vRegDate, setVRegDate] = useState('');
  const [vSelfOrMarket, setVSelfOrMarket] = useState<'S' | 'M' | ''>('S');
  const [vTdsDeclaration, setVTdsDeclaration] = useState<'Y' | 'N' | ''>('N');
  const [vRoadTaxNo, setVRoadTaxNo] = useState('');
  const [vInsCompany, setVInsCompany] = useState('');
  const [vInsCertNo, setVInsCertNo] = useState('');
  const [vPermitNo, setVPermitNo] = useState('');
  const [vPermitValidFrom, setVPermitValidFrom] = useState('');
  const [vFitCertNo, setVFitCertNo] = useState('');
  const [vPucCertNo, setVPucCertNo] = useState('');
  const [vOwnerPan, setVOwnerPan] = useState('');
  const [vOwnerAddr, setVOwnerAddr] = useState('');
  const [vSaveYn, setVSaveYn] = useState<'Y' | 'N'>('Y');
  const [vShowOtherDetails, setVShowOtherDetails] = useState(false);
  const [vMultiSelections, setVMultiSelections] = useState<Record<string, string[]>>({});

  // Driver form + Inline Edit state
  const [editingDriverId, setEditingDriverId] = useState<string | null>(null);
  const [dName, setDName] = useState('');
  const [dFatherName, setDFatherName] = useState('');
  const [dMode, setDMode] = useState<'S' | 'M'>('S');
  const [dTdsPct, setDTdsPct] = useState('0');
  const [dAdditionalDrivers, setDAdditionalDrivers] = useState<MultiRoleEntityRow[]>([]);
  const [dDl, setDDl] = useState('');
  const [dExp, setDExp] = useState('');
  const [dPhone, setDPhone] = useState('');
  const [dAddr, setDAddr] = useState('');
  const [dPinCode, setDPinCode] = useState('');
  const [dCountry, setDCountry] = useState<SupportedCountry>('India');
  const [dAadhaar, setDAadhaar] = useState('');
  const [dPan, setDPan] = useState('');
  const [dBankName, setDBankName] = useState('');
  const [dBankAddress, setDBankAddress] = useState('');
  const [dBankAcc, setDBankAcc] = useState('');
  const [dBankIfsc, setDBankIfsc] = useState('');
  const [dVoterId, setDVoterId] = useState('');
  const [dEditName, setDEditName] = useState('');
  const [dSaveYn, setDSaveYn] = useState<'Y' | 'N'>('Y');
  const [dShowOtherDetails, setDShowOtherDetails] = useState(false);
  const [dMultiSelections, setDMultiSelections] = useState<Record<string, string[]>>({});

  // Attached KYC document scan previews + USB Scanner Auto-Watch state for all 4 KYC sheets
  const [oKycImg, setOKycImg] = useState('');
  const [bKycImg, setBKycImg] = useState('');
  const [vKycImg, setVKycImg] = useState('');
  const [dKycImg, setDKycImg] = useState('');
  const [kycScanStatus, setKycScanStatus] = useState<string | null>(null);
  const [kycScanning, setKycScanning] = useState(false);
  const [kycFilterMode, setKycFilterMode] = useState<ScannerFilterMode>('magic_color');
  const [kycUsbFolder, setKycUsbFolder] = useState('');
  const [kycUsbWatching, setKycUsbWatching] = useState(false);
  const kycUsbWatcherRef = useRef<UsbScannerWatcherHandle | null>(null);
  const kycFileInputRef = useRef<HTMLInputElement | null>(null);
  const kycTargetRoleRef = useRef<'Lorry Owner' | 'Broker' | 'Vehicle' | 'Driver'>('Lorry Owner');

  useEffect(() => {
    return () => {
      kycUsbWatcherRef.current?.stop();
      kycUsbWatcherRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (tab === 'parties' && kycUsbWatcherRef.current) {
      kycUsbWatcherRef.current.stop();
      kycUsbWatcherRef.current = null;
      setKycUsbWatching(false);
      setKycUsbFolder('');
    }
    setKycScanStatus(null);
  }, [tab]);

  useAutoPinLookup(pAddr, pPinCode, pCountry, (pin, country) => {
    setPPinCode(pin);
    setPCountry(country);
  });
  useAutoPinLookup(oAddr, oPinCode, oCountry, (pin, country) => {
    setOPinCode(pin);
    setOCountry(country);
  });
  useAutoPinLookup(bAddr, bPinCode, bCountry, (pin, country) => {
    setBPinCode(pin);
    setBCountry(country);
  });
  useAutoPinLookup(dAddr, dPinCode, dCountry, (pin, country) => {
    setDPinCode(pin);
    setDCountry(country);
  });

  const fyScopedParties = useMemo(
    () =>
      activeFy
        ? parties.filter((p) => matchesMasterFinancialYear(p.financialYear, activeFy))
        : parties,
    [parties, activeFy]
  );

  const ownersList = useMemo(
    () => filterStrictTruckOwners(fyScopedParties),
    [fyScopedParties]
  );

  const brokersList = useMemo(
    () => filterStrictBrokers(fyScopedParties),
    [fyScopedParties]
  );

  const customerPartiesList = useMemo(
    () =>
      fyScopedParties.filter(
        (p) =>
          isBillingCustomerType(p.partyType) &&
          !p.id.startsWith('dbf_brk_') &&
          !p.id.startsWith('brk_') &&
          !p.id.startsWith('dbf_own_') &&
          !p.id.startsWith('own_')
      ),
    [fyScopedParties]
  );

  const partySeparationPreview = useMemo(
    () =>
      analyzeAndSeparateMisclassifiedParties({
        parties,
        drivers,
        lorryHires,
        invoices,
        consignments,
        extraOwnerNames: vehicles.map((v) => v.ownerName || '').filter(Boolean),
      }),
    [parties, drivers, lorryHires, invoices, consignments, vehicles]
  );

  const activePartyDirectory = useMemo(
    () => (partyFilterMode === 'customers' ? customerPartiesList : fyScopedParties),
    [partyFilterMode, customerPartiesList, fyScopedParties]
  );

  const filteredParties = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    const list = !q
      ? activePartyDirectory
      : activePartyDirectory.filter((p) =>
          `${p.name} ${p.partyType} ${p.gstin || ''} ${p.phone || ''} ${p.address || ''} ${p.tradeLicenseNo || ''}`
            .toLowerCase()
            .includes(q)
        );
    return [...list].sort((a, b) => compareDocNumbersNaturally(a.name, b.name, 'asc'));
  }, [activePartyDirectory, debouncedSearch]);

  const filteredOwners = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    const list = !q
      ? ownersList
      : ownersList.filter((o) =>
          `${o.name} ${o.transportName || ''} ${o.phone || ''} ${o.pan || ''} ${o.aadhaarNo || ''} ${o.gstin || ''} ${o.bankAccountNo || ''}`
            .toLowerCase()
            .includes(q)
        );
    return [...list].sort((a, b) => compareDocNumbersNaturally(a.name, b.name, 'asc'));
  }, [ownersList, debouncedSearch]);

  const filteredBrokers = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    const list = !q
      ? brokersList
      : brokersList.filter((b) =>
          `${b.name} ${b.transportName || ''} ${b.phone || ''} ${b.gstin || ''} ${b.tradeLicenseNo || ''} ${b.pan || ''} ${b.aadhaarNo || ''}`
            .toLowerCase()
            .includes(q)
        );
    return [...list].sort((a, b) => compareDocNumbersNaturally(a.name, b.name, 'asc'));
  }, [brokersList, debouncedSearch]);

  const filteredVehicles = useMemo(() => {
    const base = activeFy
      ? vehicles.filter((v) => matchesMasterFinancialYear(v.financialYear, activeFy))
      : vehicles;
    const q = debouncedSearch.trim().toLowerCase();
    const list = !q
      ? base
      : base.filter((v) =>
          `${v.truckNo} ${v.ownerName} ${v.vehicleType || ''} ${v.ownerPhone || ''}`.toLowerCase().includes(q)
        );
    return [...list].sort((a, b) => compareDocNumbersNaturally(a.truckNo, b.truckNo, 'asc'));
  }, [vehicles, activeFy, debouncedSearch]);

  const filteredDrivers = useMemo(() => {
    const fyDrv = activeFy
      ? drivers.filter((d) => matchesMasterFinancialYear(d.financialYear, activeFy))
      : drivers;
    const base = filterStrictDrivers(fyDrv, parties);
    const q = debouncedSearch.trim().toLowerCase();
    const list = !q
      ? base
      : base.filter((d) =>
          `${d.name} ${d.fatherName || ''} ${d.dlNo} ${d.phone || ''} ${d.panNo || ''} ${d.aadhaarNo || ''}`
            .toLowerCase()
            .includes(q)
        );
    return [...list].sort((a, b) => compareDocNumbersNaturally(a.name, b.name, 'asc'));
  }, [drivers, parties, activeFy, debouncedSearch]);

  const resetPartyForm = () => {
    setEditingPartyId(null);
    setPickerPartyId('');
    setPickerPartyText('');
    setPCode('');
    setPName('');
    setPType('Customer');
    setPAddr('');
    setPCity('');
    setPPinCode('');
    setPCountry('India');
    setPStateCode('19');
    setPStateName('West Bengal');
    setPGstin('');
    setPPan('');
    setPPhone('');
    setPEmail('');
    setPContactPerson('');
    setPPreferredChannel('WhatsApp Only');
    setPOpening('0');
    setPBalType('Dr');
    setPContactWarn(null);
  };

  const loadPartyForEdit = (p: Party) => {
    setEditingPartyId(p.id);
    setPickerPartyId(p.id);
    setPickerPartyText(p.name);
    setPCode(p.partyCode || '');
    setPName(p.name || '');
    setPType(p.partyType || 'Customer');
    setPAddr(p.address || '');
    setPCity(p.city || extractCityFromAddress(p.address) || '');
    setPPinCode(p.pinCode || '');
    setPCountry((p.country as SupportedCountry) || 'India');
    const inferred = inferGstStateCodeAndName({ gstin: p.gstin || '', address: p.address || '' });
    setPStateCode(p.gstStateCode || p.stateCode || inferred.code || '19');
    setPStateName(p.gstStateName || p.stateName || inferred.name || 'West Bengal');
    setPGstin(p.gstin || '');
    setPPan(p.pan || '');
    setPPhone(p.phone || '');
    setPEmail(p.email || '');
    setPContactPerson(p.contactPerson || '');
    setPPreferredChannel(
      (p.preferredChannel as 'WhatsApp Only' | 'Email Only' | 'Both') || 'WhatsApp Only'
    );
    setPOpening(String(p.openingBalance ?? 0));
    setPBalType(p.balanceType || 'Dr');
    setPContactWarn(null);
  };

  useEffect(() => {
    if (!initialEditParty) return;
    setTab('parties');
    loadPartyForEdit(initialEditParty);
    onClearInitialEditParty?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditParty]);

  const resetOwnerForm = () => {
    setEditingOwnerId(null);
    setPickerOwnerId('');
    setPickerOwnerText('');
    setOName('');
    setOTransportName('');
    setOFirstOwner('');
    setOSecondOwner('');
    setODeedNo('');
    setODeedDate('');
    setOAdditionalOwners([]);
    setOMode('S');
    setOTdsPct('0');
    setOPhone('');
    setOAddr('');
    setOPinCode('');
    setOCountry('India');
    setOAadhaar('');
    setOPan('');
    setOGstin('');
    setOBankName('');
    setOBankAddress('');
    setOBankAcc('');
    setOBankIfsc('');
    setOVoterId('');
    setOEditName('');
    setOSaveYn('Y');
    setOMultiSelections({});
    setOOpening('0');
    setOKycImg('');
  };

  const loadOwnerForEdit = (o: Party) => {
    const first = o.firstOwnerName || o.name || '';
    const extra = (o.extra_data || {}) as Record<string, unknown>;
    setEditingOwnerId(o.id);
    setPickerOwnerId(o.id);
    setPickerOwnerText(o.name || first);
    setOName(first);
    setOTransportName(o.transportName || '');
    setOFirstOwner(first);
    setOSecondOwner(o.secondOwnerName || '');
    setODeedNo(o.deedNo || '');
    setODeedDate(o.deedDate || '');
    const mappedAdditional = Array.isArray(o.additionalOwners)
      ? o.additionalOwners.map((ao) => ({
          ownerName: ao.ownerName || '',
          deedNo: ao.deedNo || '',
          deedDate: ao.deedDate || '',
          pan: ao.pan || '',
          phone: ao.phone || '',
          aadhaarNo: ao.aadhaarNo || '',
          bankName: ao.bankName || '',
          bankAccountNo: ao.bankAccountNo || '',
          bankIfsc: ao.bankIfsc || '',
          tdsRatePct: ao.tdsRatePct ?? 0,
        }))
      : [];
    setOAdditionalOwners(mappedAdditional);
    setOMode(o.roleMode || (mappedAdditional.length > 0 || o.secondOwnerName ? 'M' : 'S'));
    setOTdsPct(String(o.tdsRatePct ?? 0));
    setOPhone(o.phone || '');
    setOAddr(o.address || '');
    setOPinCode(o.pinCode || '');
    setOCountry((o.country as SupportedCountry) || 'India');
    setOAadhaar(o.aadhaarNo || '');
    setOPan(o.pan || '');
    setOGstin(o.gstin || '');
    setOBankName(o.bankName || '');
    setOBankAddress(typeof extra.bankAddress === 'string' ? extra.bankAddress : '');
    setOBankAcc(o.bankAccountNo || '');
    setOBankIfsc(o.bankIfsc || '');
    setOVoterId(typeof extra.voterId === 'string' ? extra.voterId : '');
    setOEditName(typeof extra.editName === 'string' ? extra.editName : first);
    setOSaveYn('Y');
    const savedMulti =
      extra.multiFieldValues && typeof extra.multiFieldValues === 'object'
        ? (extra.multiFieldValues as Record<string, string[]>)
        : {};
    setOMultiSelections(savedMulti);
    setOOpening(String(o.openingBalance ?? 0));
  };

  const resetBrokerForm = () => {
    setEditingBrokerId(null);
    setPickerBrokerId('');
    setPickerBrokerText('');
    setBName('');
    setBTransportName('');
    setBMode('S');
    setBTdsPct('0');
    setBAdditionalBrokers([]);
    setBPhone('');
    setBAddr('');
    setBPinCode('');
    setBCountry('India');
    setBGstin('');
    setBTradeLicense('');
    setBAadhaar('');
    setBPan('');
    setBBankName('');
    setBBankAddress('');
    setBBankAcc('');
    setBBankIfsc('');
    setBVoterId('');
    setBContactPerson('');
    setBEditName('');
    setBSaveYn('Y');
    setBMultiSelections({});
    setBOpening('0');
    setBKycImg('');
  };

  const loadBrokerForEdit = (b: Party) => {
    setEditingBrokerId(b.id);
    setPickerBrokerId(b.id);
    setPickerBrokerText(b.name);
    setBName(b.name || '');
    setBTransportName(b.transportName || '');
    const extras = Array.isArray(b.additionalBrokers) ? b.additionalBrokers : [];
    setBAdditionalBrokers(extras);
    setBMode(b.roleMode || (extras.length > 0 ? 'M' : 'S'));
    setBTdsPct(String(b.tdsRatePct ?? 0));
    setBPhone(b.phone || '');
    setBAddr(b.address || '');
    setBPinCode(b.pinCode || '');
    setBCountry((b.country as SupportedCountry) || 'India');
    setBGstin(b.gstin || '');
    setBTradeLicense(b.tradeLicenseNo || '');
    setBAadhaar(b.aadhaarNo || '');
    setBPan(b.pan || '');
    setBBankName(b.bankName || '');
    const extra = (b.extra_data || {}) as Record<string, unknown>;
    setBBankAddress(typeof extra.bankAddress === 'string' ? extra.bankAddress : '');
    setBBankAcc(b.bankAccountNo || '');
    setBBankIfsc(b.bankIfsc || '');
    setBVoterId(typeof extra.voterId === 'string' ? extra.voterId : '');
    setBContactPerson(typeof extra.contactPerson === 'string' ? extra.contactPerson : '');
    setBEditName(typeof extra.editName === 'string' ? extra.editName : '');
    setBSaveYn('Y');
    const savedMulti =
      extra.multiFieldValues && typeof extra.multiFieldValues === 'object' && !Array.isArray(extra.multiFieldValues)
        ? (() => {
            const cleaned: Record<string, string[]> = {};
            for (const [k, val] of Object.entries(extra.multiFieldValues as Record<string, unknown>)) {
              if (Array.isArray(val)) {
                cleaned[k] = val.map((x) => String(x || '').trim()).filter(Boolean);
              }
            }
            return cleaned;
          })()
        : {};
    setBMultiSelections(savedMulti);
    setBOpening(String(b.openingBalance ?? 0));
  };

  const resetVehicleForm = () => {
    setEditingVehicleId(null);
    setPickerVehicleId('');
    setPickerVehicleText('');
    setVTruck('');
    setVMake('');
    setVBodyType('');
    setVColor('');
    setVType('22 FT Open Trailer');
    setVOwner('');
    setVPhone('');
    setVEngine('');
    setVChassis('');
    setVFit('');
    setVIns('');
    setVPermit('');
    setVNatPermit('');
    setVRc('');
    setVRoadTax('');
    setVPuc('');
    setVRegDate('');
    setVSelfOrMarket('S');
    setVTdsDeclaration('N');
    setVRoadTaxNo('');
    setVInsCompany('');
    setVInsCertNo('');
    setVPermitNo('');
    setVPermitValidFrom('');
    setVFitCertNo('');
    setVPucCertNo('');
    setVOwnerPan('');
    setVOwnerAddr('');
    setVSaveYn('Y');
    setVMultiSelections({});
    setVKycImg('');
  };

  const loadVehicleForEdit = (v: Vehicle) => {
    setEditingVehicleId(v.id);
    setPickerVehicleId(v.id);
    setPickerVehicleText(v.truckNo);
    setVTruck(v.truckNo || '');
    setVMake(v.vehicleMake || '');
    setVBodyType(v.bodyType || '');
    setVColor(v.vehicleColor || '');
    setVType(v.vehicleType || v.bodyType || '22 FT Open Trailer');
    setVOwner(v.ownerName || '');
    setVPhone(v.ownerPhone || '');
    setVEngine(v.engineNo || '');
    setVChassis(v.chassisNo || '');
    setVFit(v.fitnessExpiry || '');
    setVIns(v.insuranceExpiry || '');
    setVPermit(v.permitExpiry || '');
    setVNatPermit(v.nationalPermitExpiry || '');
    setVRc(v.rcExpiry || '');
    setVRoadTax(v.roadTaxExpiry || '');
    setVPuc(v.pucExpiry || '');
    const extra = (v.extra_data || {}) as Record<string, unknown>;
    setVRegDate(typeof extra.registrationDate === 'string' ? extra.registrationDate : '');
    setVSelfOrMarket(
      extra.selfOrMarket === 'M' ? 'M' : extra.selfOrMarket === 'S' ? 'S' : 'S'
    );
    setVTdsDeclaration(
      extra.tdsDeclaration === 'Y' ? 'Y' : extra.tdsDeclaration === 'N' ? 'N' : 'N'
    );
    setVRoadTaxNo(typeof extra.roadTaxTokenNo === 'string' ? extra.roadTaxTokenNo : '');
    setVInsCompany(typeof extra.insuranceCompany === 'string' ? extra.insuranceCompany : '');
    setVInsCertNo(typeof extra.insuranceCertNo === 'string' ? extra.insuranceCertNo : '');
    setVPermitNo(typeof extra.permitNo === 'string' ? extra.permitNo : '');
    setVPermitValidFrom(typeof extra.permitValidFrom === 'string' ? extra.permitValidFrom : '');
    setVFitCertNo(typeof extra.fitnessCertNo === 'string' ? extra.fitnessCertNo : '');
    setVPucCertNo(typeof extra.pollutionCertNo === 'string' ? extra.pollutionCertNo : '');
    setVOwnerPan(typeof extra.ownerPan === 'string' ? extra.ownerPan : '');
    setVOwnerAddr(typeof extra.ownerAddress === 'string' ? extra.ownerAddress : '');
    setVSaveYn('Y');
    const savedMulti =
      extra.multiFieldValues && typeof extra.multiFieldValues === 'object' && !Array.isArray(extra.multiFieldValues)
        ? (() => {
            const cleaned: Record<string, string[]> = {};
            for (const [k, val] of Object.entries(extra.multiFieldValues as Record<string, unknown>)) {
              if (Array.isArray(val)) {
                cleaned[k] = val.map((x) => String(x || '').trim()).filter(Boolean);
              }
            }
            return cleaned;
          })()
        : {};
    setVMultiSelections(savedMulti);
  };

  const resetDriverForm = () => {
    setEditingDriverId(null);
    setPickerDriverId('');
    setPickerDriverText('');
    setDName('');
    setDFatherName('');
    setDMode('S');
    setDTdsPct('0');
    setDAdditionalDrivers([]);
    setDDl('');
    setDExp('');
    setDPhone('');
    setDAddr('');
    setDPinCode('');
    setDCountry('India');
    setDAadhaar('');
    setDPan('');
    setDBankName('');
    setDBankAddress('');
    setDBankAcc('');
    setDBankIfsc('');
    setDVoterId('');
    setDEditName('');
    setDSaveYn('Y');
    setDMultiSelections({});
    setDKycImg('');
  };

  const loadDriverForEdit = (d: Driver) => {
    setEditingDriverId(d.id);
    setPickerDriverId(d.id);
    setPickerDriverText(d.name);
    setDName(d.name || '');
    setDFatherName(d.fatherName || '');
    const extras = Array.isArray(d.additionalDrivers) ? d.additionalDrivers : [];
    setDAdditionalDrivers(extras);
    setDMode(d.roleMode || (extras.length > 0 ? 'M' : 'S'));
    setDTdsPct(String(d.tdsRatePct ?? 0));
    setDDl(d.dlNo || '');
    setDExp(d.dlExpiry || '');
    setDPhone(d.phone || '');
    setDAddr(d.address || '');
    setDPinCode(d.pinCode || '');
    setDCountry((d.country as SupportedCountry) || 'India');
    setDAadhaar(d.aadhaarNo || '');
    setDPan(d.panNo || '');
    setDBankName(d.bankName || '');
    const extraData = (d.extra_data || {}) as Record<string, unknown>;
    setDBankAddress(typeof extraData.bankAddress === 'string' ? extraData.bankAddress : '');
    setDBankAcc(d.bankAccountNo || '');
    setDBankIfsc(d.bankIfsc || '');
    setDVoterId(typeof extraData.voterId === 'string' ? extraData.voterId : '');
    setDEditName(typeof extraData.editName === 'string' ? extraData.editName : '');
    setDSaveYn('Y');
    const savedMulti = extraData.multiFieldValues;
    if (savedMulti && typeof savedMulti === 'object' && !Array.isArray(savedMulti)) {
      const cleaned: Record<string, string[]> = {};
      for (const [k, val] of Object.entries(savedMulti as Record<string, unknown>)) {
        if (Array.isArray(val)) {
          cleaned[k] = val.map((x) => String(x || '').trim()).filter(Boolean);
        }
      }
      setDMultiSelections(cleaned);
    } else {
      setDMultiSelections({});
    }
  };

  const handleSeparatePartiesInline = async () => {
    setCleaningParties(true);
    setStatusMsg(null);
    try {
      const analysis = partySeparationPreview;
      if (analysis.updatedParties.length === 0 && analysis.duplicatePartyIds.length === 0) {
        setStatusMsg('All Brokers, Lorry Owners & Drivers are already cleanly separated from Billing Customers.');
        return;
      }
      if (analysis.updatedParties.length > 0) {
        await bulkUpsertDocuments(
          'parties',
          analysis.updatedParties as unknown as Array<Record<string, unknown>>
        );
      }
      for (const dupId of analysis.duplicatePartyIds) {
        await removeDocument('parties', dupId);
      }
      playVerifiedBeep();
      setStatusMsg(
        `Separated ${analysis.brokersSeparated} Broker(s), ${analysis.ownersSeparated} Owner(s), ${analysis.driversSeparated} Driver(s) out of Customers & Ledgers (${analysis.duplicatesMerged} merged).`
      );
    } finally {
      setCleaningParties(false);
    }
  };

  const handleSaveParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim() || readOnly) return;
    const op = Number(pOpening) || 0;
    const validation = validatePartyMasterInput({
      existingParties: parties,
      excludeId: editingPartyId,
      activeFy,
      partyCode: pCode,
      name: pName,
      partyType: pType,
      address: pAddr,
      city: pCity,
      pinCode: pPinCode,
      country: pCountry,
      gstin: pGstin,
      pan: pPan,
      phone: pPhone,
      email: pEmail,
      contactPerson: pContactPerson,
      openingBalance: op,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      const msg = validation.errors.join(' · ');
      setPContactWarn(msg);
      setStatusMsg(`Blocked Save: ${msg}`);
      return;
    }
    setPContactWarn(null);
    const norm = validation.normalized;
    const targetId = editingPartyId || makeSafeDocId('party');
    const isNew = !editingPartyId;
    const existingRecord = editingPartyId ? parties.find((p) => p.id === editingPartyId) : undefined;
    const preservedCurrentBal = isNew
      ? norm.openingBalance
      : typeof existingRecord?.currentBalance === 'number'
        ? existingRecord.currentBalance
        : norm.openingBalance;
    const inferredState = inferGstStateCodeAndName({ gstin: norm.gstin, address: norm.address });
    const finalStateCode = (pStateCode || inferredState.code || '').trim();
    const matchedStateOpt = GST_STATE_CODE_OPTIONS.find((s) => s.code === finalStateCode);
    const finalStateName = pStateName.trim() || matchedStateOpt?.name || inferredState.name || '';
    await upsertDocument(
      'parties',
      targetId,
      {
        partyCode: norm.partyCode,
        name: norm.name,
        partyType: pType,
        address: norm.address,
        city: (norm.city || extractCityFromAddress(norm.address) || '').trim(),
        pinCode: norm.pinCode,
        country: pCountry,
        gstStateCode: finalStateCode,
        gstStateName: finalStateName,
        gstin: norm.gstin,
        pan: norm.pan,
        phone: norm.phone,
        email: norm.email,
        contactPerson: norm.contactPerson,
        preferredChannel: pPreferredChannel,
        openingBalance: norm.openingBalance,
        currentBalance: preservedCurrentBal,
        balanceType: pBalType,
        ...(isNew && activeFy ? { financialYear: normalizeFyLabel(activeFy) } : {}),
        ownerUid,
      },
      isNew
    );
    playVerifiedBeep();
    setStatusMsg(`${isNew ? 'Added' : 'Updated'} Party "${norm.name}" cleanly.`);
    resetPartyForm();
  };

  const handleSaveOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (oSaveYn !== 'Y') {
      setStatusMsg('Save (Y/N) is set to "N". Change Save (Y/N) to "Y" to save Lorry Owner record.');
      return;
    }
    const primaryOwnerName = (oFirstOwner.trim() || oName.trim());
    if (!primaryOwnerName || readOnly || blockLocks.owners) return;
    const op = Number(oOpening) || 0;
    const activeCoOwners =
      oMode === 'M'
        ? oAdditionalOwners.filter((ao) => ao.ownerName.trim() || ao.deedNo.trim())
        : [];
    const validation = validateOwnerMasterInput({
      existingParties: parties,
      excludeId: editingOwnerId,
      activeFy,
      primaryOwnerName,
      transportName: oTransportName,
      secondOwnerName: oSecondOwner,
      deedNo: oDeedNo,
      phone: oPhone,
      address: oAddr,
      pinCode: oPinCode,
      country: oCountry,
      aadhaarNo: oAadhaar,
      pan: oPan,
      gstin: oGstin,
      bankName: oBankName,
      bankAccountNo: oBankAcc,
      bankIfsc: oBankIfsc,
      tdsRatePct: Number(oTdsPct) || 0,
      openingBalance: op,
      additionalOwners: activeCoOwners,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setStatusMsg(`Blocked Save (Lorry Owner): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const targetId = editingOwnerId || makeSafeDocId('own');
    const isNew = !editingOwnerId;
    const existingRecord = editingOwnerId ? parties.find((p) => p.id === editingOwnerId) : undefined;
    const preservedCurrentBal = isNew
      ? norm.openingBalance
      : typeof existingRecord?.currentBalance === 'number'
        ? existingRecord.currentBalance
        : norm.openingBalance;
    const prevExtra = (existingRecord?.extra_data || {}) as Record<string, unknown>;
    await upsertDocument(
      'parties',
      targetId,
      {
        name: norm.name,
        transportName: norm.transportName,
        firstOwnerName: norm.name,
        secondOwnerName: norm.secondOwnerName,
        deedNo: norm.deedNo,
        deedDate: oDeedDate,
        additionalOwners:
          oMode === 'M'
            ? activeCoOwners.map((ao) => ({
                ownerName: ao.ownerName.trim(),
                deedNo: ao.deedNo.trim().toUpperCase(),
                deedDate: ao.deedDate || '',
                pan: ao.pan.trim().toUpperCase(),
                phone: ao.phone.trim(),
                aadhaarNo: (ao.aadhaarNo || '').trim(),
                bankName: (ao.bankName || '').trim(),
                bankAccountNo: (ao.bankAccountNo || '').trim(),
                bankIfsc: (ao.bankIfsc || '').trim().toUpperCase(),
                tdsRatePct: Number(ao.tdsRatePct) || 0,
              }))
            : [],
        roleMode: oMode,
        tdsRatePct: norm.tdsRatePct,
        partyType: 'TruckOwner',
        phone: norm.phone,
        address: norm.address,
        pinCode: norm.pinCode,
        country: oCountry,
        aadhaarNo: norm.aadhaarNo,
        pan: norm.pan,
        gstin: norm.gstin,
        bankName: norm.bankName,
        bankAccountNo: norm.bankAccountNo,
        bankIfsc: norm.bankIfsc,
        email: '',
        openingBalance: norm.openingBalance,
        currentBalance: preservedCurrentBal,
        balanceType: 'Cr',
        extra_data: {
          ...prevExtra,
          voterId: oVoterId.trim().toUpperCase(),
          bankAddress: oBankAddress.trim(),
          editName: oEditName.trim(),
          multiFieldValues: oMultiSelections,
        },
        ...(isNew && activeFy ? { financialYear: normalizeFyLabel(activeFy) } : {}),
        ownerUid,
      },
      isNew
    );
    playVerifiedBeep();
    setStatusMsg(`${isNew ? 'Added' : 'Updated'} Lorry Owner "${norm.name}" to OWNER.DBF.`);
    resetOwnerForm();
  };

  const handleSaveBroker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (bSaveYn !== 'Y') {
      setStatusMsg('Save (Y/N) is set to "N". Change Save (Y/N) to "Y" to save Broker record.');
      return;
    }
    if (!bName.trim() || readOnly || blockLocks.brokers) return;
    const op = Number(bOpening) || 0;
    const activeCoBrokers =
      bMode === 'M'
        ? bAdditionalBrokers.filter((ab) => ab.name.trim())
        : [];
    const validation = validateBrokerMasterInput({
      existingParties: parties,
      excludeId: editingBrokerId,
      activeFy,
      name: bName,
      transportName: bTransportName,
      phone: bPhone,
      address: bAddr,
      pinCode: bPinCode,
      country: bCountry,
      gstin: bGstin,
      tradeLicenseNo: bTradeLicense,
      aadhaarNo: bAadhaar,
      pan: bPan,
      bankName: bBankName,
      bankAccountNo: bBankAcc,
      bankIfsc: bBankIfsc,
      tdsRatePct: Number(bTdsPct) || 0,
      openingBalance: op,
      additionalBrokers: activeCoBrokers,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setStatusMsg(`Blocked Save (Broker): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const targetId = editingBrokerId || makeSafeDocId('brk');
    const isNew = !editingBrokerId;
    const existingRecord = editingBrokerId ? parties.find((p) => p.id === editingBrokerId) : undefined;
    const preservedCurrentBal = isNew
      ? norm.openingBalance
      : typeof existingRecord?.currentBalance === 'number'
        ? existingRecord.currentBalance
        : norm.openingBalance;
    const prevExtra = (existingRecord?.extra_data || {}) as Record<string, unknown>;
    await upsertDocument(
      'parties',
      targetId,
      {
        name: norm.name,
        transportName: norm.transportName,
        partyType: 'Broker',
        roleMode: bMode,
        tdsRatePct: norm.tdsRatePct,
        additionalBrokers:
          bMode === 'M'
            ? activeCoBrokers.map((ab) => ({
                name: ab.name.trim(),
                pan: (ab.pan || '').trim().toUpperCase(),
                mobile: (ab.mobile || '').trim(),
                bankName: (ab.bankName || '').trim(),
                bankAccountNo: (ab.bankAccountNo || '').trim(),
                bankIfsc: (ab.bankIfsc || '').trim().toUpperCase(),
                tdsRatePct: Number(ab.tdsRatePct) || 0,
              }))
            : [],
        phone: norm.phone,
        address: norm.address,
        pinCode: norm.pinCode,
        country: bCountry,
        gstin: norm.gstin,
        tradeLicenseNo: norm.tradeLicenseNo,
        aadhaarNo: norm.aadhaarNo,
        pan: norm.pan,
        bankName: norm.bankName,
        bankAccountNo: norm.bankAccountNo,
        bankIfsc: norm.bankIfsc,
        email: '',
        openingBalance: norm.openingBalance,
        currentBalance: preservedCurrentBal,
        balanceType: 'Cr',
        extra_data: {
          ...prevExtra,
          voterId: bVoterId.trim().toUpperCase(),
          contactPerson: bContactPerson.trim(),
          bankAddress: bBankAddress.trim(),
          editName: bEditName.trim(),
          multiFieldValues: bMultiSelections,
        },
        ...(isNew && activeFy ? { financialYear: normalizeFyLabel(activeFy) } : {}),
        ownerUid,
      },
      isNew
    );
    playVerifiedBeep();
    setStatusMsg(`${isNew ? 'Added' : 'Updated'} Broker "${norm.name}" to BROKER.DBF.`);
    resetBrokerForm();
  };

  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (vSaveYn !== 'Y') {
      setStatusMsg('Save (Y/N) is set to "N". Change Save (Y/N) to "Y" to save Vehicle record.');
      return;
    }
    if (!vTruck.trim() || !vOwner.trim() || readOnly || blockLocks.vehicles) return;
    const validation = validateVehicleMasterInput({
      existingVehicles: vehicles,
      excludeId: editingVehicleId,
      activeFy,
      truckNo: vTruck,
      ownerName: vOwner,
      ownerPhone: vPhone,
      vehicleType: vType,
      vehicleMake: vMake,
      bodyType: vBodyType,
      vehicleColor: vColor,
      engineNo: vEngine,
      chassisNo: vChassis,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setStatusMsg(`Blocked Save (Vehicle): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const targetId = editingVehicleId || makeSafeDocId('veh');
    const isNew = !editingVehicleId;
    const existingRecord = editingVehicleId ? vehicles.find((v) => v.id === editingVehicleId) : undefined;
    const prevExtra = (existingRecord?.extra_data || {}) as Record<string, unknown>;
    await upsertDocument(
      'vehicles',
      targetId,
      {
        truckNo: norm.truckNo,
        vehicleMake: norm.vehicleMake,
        bodyType: norm.bodyType,
        vehicleColor: norm.vehicleColor,
        vehicleType: norm.vehicleType || norm.bodyType,
        ownerName: norm.ownerName,
        ownerPhone: norm.ownerPhone,
        engineNo: norm.engineNo,
        chassisNo: norm.chassisNo,
        fitnessExpiry: vFit,
        insuranceExpiry: vIns,
        permitExpiry: vPermit,
        nationalPermitExpiry: vNatPermit,
        rcExpiry: vRc,
        roadTaxExpiry: vRoadTax,
        pucExpiry: vPuc,
        extra_data: {
          ...prevExtra,
          registrationDate: vRegDate,
          selfOrMarket: vSelfOrMarket || 'S',
          tdsDeclaration: vTdsDeclaration || 'N',
          roadTaxTokenNo: vRoadTaxNo.trim().toUpperCase(),
          insuranceCompany: vInsCompany.trim(),
          insuranceCertNo: vInsCertNo.trim().toUpperCase(),
          permitNo: vPermitNo.trim().toUpperCase(),
          permitValidFrom: vPermitValidFrom,
          fitnessCertNo: vFitCertNo.trim().toUpperCase(),
          pollutionCertNo: vPucCertNo.trim().toUpperCase(),
          ownerPan: vOwnerPan.trim().toUpperCase(),
          ownerAddress: vOwnerAddr.trim(),
          multiFieldValues: vMultiSelections,
        },
        ...(isNew && activeFy ? { financialYear: normalizeFyLabel(activeFy) } : {}),
        ownerUid,
      },
      isNew
    );
    playVerifiedBeep();
    setStatusMsg(`${isNew ? 'Added' : 'Updated'} Vehicle "${norm.truckNo}" to VEHICLE.DBF.`);
    resetVehicleForm();
  };

  const handleSaveDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (dSaveYn !== 'Y') {
      setStatusMsg('Save (Y/N) is set to "N". Change Save (Y/N) to "Y" to save Driver record.');
      return;
    }
    if (!dName.trim() || !dDl.trim() || !dExp || readOnly || blockLocks.drivers) return;
    const activeCoDrivers =
      dMode === 'M'
        ? dAdditionalDrivers.filter((ad) => ad.name.trim())
        : [];
    const validation = validateDriverMasterInput({
      existingDrivers: drivers,
      excludeId: editingDriverId,
      activeFy,
      name: dName,
      fatherName: dFatherName,
      dlNo: dDl,
      dlExpiry: dExp,
      requireDlExpiry: true,
      phone: dPhone,
      address: dAddr,
      pinCode: dPinCode,
      country: dCountry,
      aadhaarNo: dAadhaar,
      panNo: dPan,
      bankName: dBankName,
      bankAccountNo: dBankAcc,
      bankIfsc: dBankIfsc,
      tdsRatePct: Number(dTdsPct) || 0,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setStatusMsg(`Blocked Save (Driver): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const targetId = editingDriverId || makeSafeDocId('drv');
    const isNew = !editingDriverId;
    const existingRecord = editingDriverId ? drivers.find((d) => d.id === editingDriverId) : undefined;
    const prevExtra = (existingRecord?.extra_data || {}) as Record<string, unknown>;
    await upsertDocument(
      'drivers',
      targetId,
      {
        name: norm.name,
        fatherName: norm.fatherName,
        roleMode: dMode,
        tdsRatePct: norm.tdsRatePct,
        additionalDrivers:
          dMode === 'M'
            ? activeCoDrivers.map((ad) => ({
                name: ad.name.trim(),
                pan: (ad.pan || '').trim().toUpperCase(),
                dlNo: (ad.dlNo || '').trim().toUpperCase(),
                dlExpiry: ad.dlExpiry || '',
                mobile: (ad.mobile || '').trim(),
                bankName: (ad.bankName || '').trim(),
                bankAccountNo: (ad.bankAccountNo || '').trim(),
                bankIfsc: (ad.bankIfsc || '').trim().toUpperCase(),
                tdsRatePct: Number(ad.tdsRatePct) || 0,
              }))
            : [],
        dlNo: norm.dlNo,
        dlExpiry: norm.dlExpiry,
        phone: norm.phone,
        address: norm.address,
        pinCode: norm.pinCode,
        country: dCountry,
        aadhaarNo: norm.aadhaarNo,
        panNo: norm.panNo,
        bankName: norm.bankName,
        bankAccountNo: norm.bankAccountNo,
        bankIfsc: norm.bankIfsc,
        extra_data: {
          ...prevExtra,
          voterId: dVoterId.trim().toUpperCase(),
          bankAddress: dBankAddress.trim(),
          editName: dEditName.trim(),
          multiFieldValues: dMultiSelections,
        },
        ...(isNew && activeFy ? { financialYear: normalizeFyLabel(activeFy) } : {}),
        ownerUid,
      },
      isNew
    );
    playVerifiedBeep();
    setStatusMsg(`${isNew ? 'Added' : 'Updated'} Driver "${norm.name}" to DRIVER.DBF.`);
    resetDriverForm();
  };

  const handleScanKycDocument = async (
    file: File | undefined,
    role: KycEntityRole,
    brandHint?: string
  ) => {
    if (!file) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|bmp)$/i.test(file.name)) {
      playAlertBeep();
      setKycScanStatus('Unsupported file format for KYC scan. Use JPG, PNG, or WEBP image.');
      return;
    }
    setKycScanning(true);
    setKycScanStatus(
      brandHint
        ? `USB Captured (${brandHint}) · Running 300-DPI Auto-Crop & ${role} KYC AI Extraction...`
        : `Enhancing image & extracting ${role} KYC fields via OCR + AI...`
    );
    try {
      const enhanced = await applyScanner300DpiAutoCropAndFilter(file, kycFilterMode, 1800);
      const compactImg = enhanced.dataUrl.slice(0, 400000);
      if (role === 'Lorry Owner') setOKycImg(compactImg);
      else if (role === 'Broker') setBKycImg(compactImg);
      else if (role === 'Vehicle') setVKycImg(compactImg);
      else setDKycImg(compactImg);

      const extracted = await extractKycFieldsFromDocument({
        fileOrDataUrl: enhanced.dataUrl,
        entityRole: role,
        onStatus: (m) => setKycScanStatus(m),
        allowOnlineAi: Boolean(company?.backgroundAiEnabled),
      });

      let populatedCount = 0;
      const hit = (val?: string) => {
        if (val && val.trim()) {
          populatedCount += 1;
          return true;
        }
        return false;
      };

      if (role === 'Lorry Owner') {
        if (hit(extracted.name)) {
          setOName(extracted.name!.trim());
          setOFirstOwner(extracted.name!.trim());
        }
        if (hit(extracted.phone)) setOPhone(extracted.phone!.trim());
        if (hit(extracted.address)) setOAddr(extracted.address!.trim());
        if (hit(extracted.pinCode)) setOPinCode(extracted.pinCode!.trim());
        if (hit(extracted.aadhaarNo)) setOAadhaar(extracted.aadhaarNo!.trim());
        if (hit(extracted.panNo)) setOPan(extracted.panNo!.trim().toUpperCase());
        if (hit(extracted.gstin)) setOGstin(extracted.gstin!.trim().toUpperCase());
        if (hit(extracted.bankName)) setOBankName(extracted.bankName!.trim());
        if (hit(extracted.bankAccountNo)) setOBankAcc(extracted.bankAccountNo!.trim());
        if (hit(extracted.bankIfsc)) setOBankIfsc(extracted.bankIfsc!.trim().toUpperCase());
      } else if (role === 'Broker') {
        if (hit(extracted.name)) setBName(extracted.name!.trim());
        if (hit(extracted.phone)) setBPhone(extracted.phone!.trim());
        if (hit(extracted.address)) setBAddr(extracted.address!.trim());
        if (hit(extracted.pinCode)) setBPinCode(extracted.pinCode!.trim());
        if (hit(extracted.gstin)) setBGstin(extracted.gstin!.trim().toUpperCase());
        if (hit(extracted.tradeLicenseNo)) setBTradeLicense(extracted.tradeLicenseNo!.trim().toUpperCase());
        if (hit(extracted.aadhaarNo)) setBAadhaar(extracted.aadhaarNo!.trim());
        if (hit(extracted.panNo)) setBPan(extracted.panNo!.trim().toUpperCase());
        if (hit(extracted.bankName)) setBBankName(extracted.bankName!.trim());
        if (hit(extracted.bankAccountNo)) setBBankAcc(extracted.bankAccountNo!.trim());
        if (hit(extracted.bankIfsc)) setBBankIfsc(extracted.bankIfsc!.trim().toUpperCase());
      } else if (role === 'Vehicle') {
        if (hit(extracted.truckNo)) setVTruck(extracted.truckNo!.trim().toUpperCase());
        if (hit(extracted.ownerName || extracted.name)) setVOwner((extracted.ownerName || extracted.name)!.trim());
        if (hit(extracted.phone)) setVPhone(extracted.phone!.trim());
        if (hit(extracted.engineNo)) setVEngine(extracted.engineNo!.trim().toUpperCase());
        if (hit(extracted.chassisNo)) setVChassis(extracted.chassisNo!.trim().toUpperCase());
        if (hit(extracted.fitnessExpiry)) setVFit(extracted.fitnessExpiry!.trim());
        if (hit(extracted.insuranceExpiry)) setVIns(extracted.insuranceExpiry!.trim());
        if (hit(extracted.permitExpiry)) setVPermit(extracted.permitExpiry!.trim());
        if (hit(extracted.roadTaxExpiry)) setVRoadTax(extracted.roadTaxExpiry!.trim());
        if (hit(extracted.pucExpiry)) setVPuc(extracted.pucExpiry!.trim());
      } else {
        if (hit(extracted.name)) setDName(extracted.name!.trim());
        if (hit(extracted.dlNo)) setDDl(extracted.dlNo!.trim().toUpperCase());
        if (hit(extracted.dlExpiry)) setDExp(extracted.dlExpiry!.trim());
        if (hit(extracted.phone)) setDPhone(extracted.phone!.trim());
        if (hit(extracted.address)) setDAddr(extracted.address!.trim());
        if (hit(extracted.pinCode)) setDPinCode(extracted.pinCode!.trim());
        if (hit(extracted.aadhaarNo)) setDAadhaar(extracted.aadhaarNo!.trim());
        if (hit(extracted.panNo)) setDPan(extracted.panNo!.trim().toUpperCase());
        if (hit(extracted.bankName)) setDBankName(extracted.bankName!.trim());
        if (hit(extracted.bankAccountNo)) setDBankAcc(extracted.bankAccountNo!.trim());
        if (hit(extracted.bankIfsc)) setDBankIfsc(extracted.bankIfsc!.trim().toUpperCase());
      }

      playVerifiedBeep();
      setKycScanStatus(
        `${role} KYC Auto-Filled (${populatedCount} field(s) extracted${brandHint ? ` via ${brandHint}` : ''}). Review & click Save or export KYC PDF.`
      );
    } catch (err) {
      playAlertBeep();
      setKycScanStatus(err instanceof Error ? err.message : 'KYC scan failed.');
    } finally {
      setKycScanning(false);
    }
  };

  const handleToggleKycUsbWatch = async (role: KycEntityRole) => {
    if (kycUsbWatcherRef.current) {
      kycUsbWatcherRef.current.stop();
      kycUsbWatcherRef.current = null;
      setKycUsbWatching(false);
      setKycUsbFolder('');
      setKycScanStatus('USB Scanner Folder Auto-Watch stopped.');
      return;
    }
    try {
      const dir = await connectUsbScannerFolder();
      const handle = await startUsbScannerFolderWatcher(dir, async (evt) => {
        await handleScanKycDocument(evt.file, role, evt.scannerBrandHint);
      });
      kycUsbWatcherRef.current = handle;
      setKycUsbFolder(handle.folderName);
      setKycUsbWatching(true);
      playVerifiedBeep();
      setKycScanStatus(
        `USB Auto-Watch ACTIVE on "${handle.folderName}" for ${role} KYC — Press SCAN on your HP / Canon / Epson / Brother scanner!`
      );
    } catch (err) {
      playAlertBeep();
      setKycScanStatus(err instanceof Error ? err.message : 'Could not open USB scanner folder.');
    }
  };

  const buildKycPdfForRole = async (
    role: KycEntityRole,
    record?: { party?: Party; vehicle?: Vehicle; driver?: Driver }
  ): Promise<{ pdf: GeneratedPdfResult; phone: string; recordName: string }> => {
    if (role === 'Lorry Owner') {
      const o = record?.party;
      const first = (o ? o.firstOwnerName || o.name : oFirstOwner || oName).trim() || 'Lorry_Owner';
      const second = (o ? o.secondOwnerName : oSecondOwner) || '';
      const deedNoVal = (o ? o.deedNo : oDeedNo) || '';
      const deedDtVal = (o ? o.deedDate : oDeedDate) || '';
      const phone = (o ? o.phone : oPhone) || '';
      const fields = [
        { label: '1st Owner Name', value: first },
        { label: '2nd Owner Name', value: second || '-' },
        { label: 'Deed No / Date', value: `${deedNoVal || '-'}${deedDtVal ? ` (${formatDateDDMMYYYY(deedDtVal)})` : ''}` },
        ...(o?.additionalOwners || ( !o ? oAdditionalOwners : [] )).filter((x) => x.ownerName).map((ao, idx) => ({
          label: `Co-Owner ${idx + 3}`,
          value: `${ao.ownerName}${ao.deedNo ? ` · Deed: ${ao.deedNo}` : ''}${ao.pan ? ` · PAN: ${ao.pan}` : ''}`,
        })),
        { label: 'Mobile / Phone', value: phone || '-' },
        { label: 'Address / City', value: (o ? o.address : oAddr) || '-' },
        { label: 'PIN Code / Country', value: `${(o ? o.pinCode : oPinCode) || '-'} (${(o ? o.country : oCountry) || 'India'})` },
        { label: 'Aadhaar Number', value: (o ? o.aadhaarNo : oAadhaar) || '-' },
        { label: 'PAN Number', value: (o ? o.pan : oPan) || '-' },
        { label: 'GSTIN', value: (o ? o.gstin : oGstin) || '-' },
        { label: 'Bank Name', value: (o ? o.bankName : oBankName) || '-' },
        { label: 'Bank Account No', value: (o ? o.bankAccountNo : oBankAcc) || '-' },
        { label: 'Bank IFSC Code', value: (o ? o.bankIfsc : oBankIfsc) || '-' },
        { label: 'Opening Balance', value: `Rs. ${formatINR(o ? o.openingBalance : Number(oOpening || 0))} Cr` },
      ];
      const pdf = await generateEntityKycPDF({
        role: 'Lorry Owner',
        recordName: first,
        fields,
        attachedImageDataUrl: !o && oKycImg ? oKycImg : undefined,
        company: effectiveCompany,
        orientation: 'p',
      });
      return { pdf, phone, recordName: first };
    }

    if (role === 'Broker') {
      const b = record?.party;
      const name = (b ? b.name : bName).trim() || 'Broker';
      const phone = (b ? b.phone : bPhone) || '';
      const fields = [
        { label: 'Broker / Agency Name', value: name },
        { label: 'Mobile / Phone', value: phone || '-' },
        { label: 'Address / City', value: (b ? b.address : bAddr) || '-' },
        { label: 'PIN Code / Country', value: `${(b ? b.pinCode : bPinCode) || '-'} (${(b ? b.country : bCountry) || 'India'})` },
        { label: 'GSTIN', value: (b ? b.gstin : bGstin) || '-' },
        { label: 'Trade License No', value: (b ? b.tradeLicenseNo : bTradeLicense) || '-' },
        { label: 'Aadhaar Number', value: (b ? b.aadhaarNo : bAadhaar) || '-' },
        { label: 'PAN Number', value: (b ? b.pan : bPan) || '-' },
        { label: 'Bank Name', value: (b ? b.bankName : bBankName) || '-' },
        { label: 'Bank Account No', value: (b ? b.bankAccountNo : bBankAcc) || '-' },
        { label: 'Bank IFSC Code', value: (b ? b.bankIfsc : bBankIfsc) || '-' },
      ];
      const pdf = await generateEntityKycPDF({
        role: 'Broker',
        recordName: name,
        fields,
        attachedImageDataUrl: !b && bKycImg ? bKycImg : undefined,
        company: effectiveCompany,
        orientation: 'p',
      });
      return { pdf, phone, recordName: name };
    }

    if (role === 'Vehicle') {
      const v = record?.vehicle;
      const name = (v ? v.truckNo : vTruck).trim().toUpperCase() || 'Vehicle';
      const phone = (v ? v.ownerPhone : vPhone) || '';
      const fields = [
        { label: 'Truck / Vehicle No', value: name },
        { label: 'Registered Owner', value: (v ? v.ownerName : vOwner) || '-' },
        { label: 'Owner Mobile', value: phone || '-' },
        { label: 'OEM Make / Color', value: `${(v ? v.vehicleMake : vMake) || '-'} · ${(v ? v.vehicleColor : vColor) || '-'}` },
        { label: 'Body Type / Capacity', value: (v ? v.bodyType || v.vehicleType : vBodyType || vType) || '-' },
        { label: 'Engine Number', value: (v ? v.engineNo : vEngine) || '-' },
        { label: 'Chassis Number', value: (v ? v.chassisNo : vChassis) || '-' },
        { label: 'Fitness Expiry', value: formatDateDDMMYYYY(v ? v.fitnessExpiry : vFit) || '-' },
        { label: 'Insurance Expiry', value: formatDateDDMMYYYY(v ? v.insuranceExpiry : vIns) || '-' },
        { label: 'Permit Expiry', value: formatDateDDMMYYYY(v ? v.permitExpiry : vPermit) || '-' },
        { label: 'Road Tax Expiry', value: formatDateDDMMYYYY(v ? v.roadTaxExpiry : vRoadTax) || '-' },
        { label: 'PUC Expiry', value: formatDateDDMMYYYY(v ? v.pucExpiry : vPuc) || '-' },
      ];
      const pdf = await generateEntityKycPDF({
        role: 'Vehicle',
        recordName: name,
        fields,
        attachedImageDataUrl: !v && vKycImg ? vKycImg : undefined,
        company: effectiveCompany,
        orientation: 'p',
      });
      return { pdf, phone, recordName: name };
    }

    const d = record?.driver;
    const name = (d ? d.name : dName).trim() || 'Driver';
    const phone = (d ? d.phone : dPhone) || '';
    const fields = [
      { label: 'Driver Full Name', value: name },
      { label: 'Mobile / Phone', value: phone || '-' },
      { label: 'Driving License (D/L No)', value: (d ? d.dlNo : dDl) || '-' },
      { label: 'D/L Expiry Date', value: formatDateDDMMYYYY(d ? d.dlExpiry : dExp) || '-' },
      { label: 'Address / City', value: (d ? d.address : dAddr) || '-' },
      { label: 'PIN Code / Country', value: `${(d ? d.pinCode : dPinCode) || '-'} (${(d ? d.country : dCountry) || 'India'})` },
      { label: 'Aadhaar Number', value: (d ? d.aadhaarNo : dAadhaar) || '-' },
      { label: 'PAN Number', value: (d ? d.panNo : dPan) || '-' },
      { label: 'Bank Name', value: (d ? d.bankName : dBankName) || '-' },
      { label: 'Bank Account No', value: (d ? d.bankAccountNo : dBankAcc) || '-' },
      { label: 'Bank IFSC Code', value: (d ? d.bankIfsc : dBankIfsc) || '-' },
    ];
    const pdf = await generateEntityKycPDF({
      role: 'Driver',
      recordName: name,
      fields,
      attachedImageDataUrl: !d && dKycImg ? dKycImg : undefined,
      company: effectiveCompany,
      orientation: 'p',
    });
    return { pdf, phone, recordName: name };
  };

  const handleKycPdfAction = async (
    role: KycEntityRole,
    action: 'pdf' | 'print' | 'whatsapp' | 'email',
    record?: { party?: Party; vehicle?: Vehicle; driver?: Driver }
  ) => {
    const { pdf, phone, recordName } = await buildKycPdfForRole(role, record);
    if (action === 'pdf') {
      if (onPreviewPdf) onPreviewPdf(pdf, 'Reports_Ledgers');
      else downloadPdfDirect(pdf);
      playVerifiedBeep();
      return;
    }
    if (action === 'print') {
      printPdfDirect(pdf);
      playVerifiedBeep();
      return;
    }
    const shareRes = await sharePdfDirect({
      pdf,
      channel: action,
      phone,
      partyName: recordName,
      docNo: `${role} KYC`,
      docLabel: `${role} KYC`,
      company: effectiveCompany,
    });
    setStatusMsg(shareRes.message);
    playVerifiedBeep();
  };

  const renderKycScanToolbar = (role: KycEntityRole) => {
    const previewUrl =
      role === 'Lorry Owner'
        ? oKycImg
        : role === 'Broker'
          ? bKycImg
          : role === 'Vehicle'
            ? vKycImg
            : dKycImg;

    return (
      <div className="px-4 py-2.5 bg-indigo-50/80 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={kycScanning}
            onClick={() => {
              kycTargetRoleRef.current = role;
              kycFileInputRef.current?.click();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer disabled:opacity-60"
          >
            <Camera className="w-3.5 h-3.5" />
            {kycScanning ? 'Scanning KYC...' : '📷 / 🔌 Scan KYC Document to Auto-Fill'}
          </button>
          <button
            type="button"
            onClick={() => void handleToggleKycUsbWatch(role)}
            disabled={!isFileSystemDirectorySupported()}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-white font-bold cursor-pointer disabled:opacity-50 ${
              kycUsbWatching
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-slate-800 hover:bg-slate-900'
            }`}
            title="Auto-capture scans from HP, Canon, Epson, or Brother USB Scanner Folder"
          >
            <Usb className="w-3.5 h-3.5" />
            {kycUsbWatching ? `Watching "${kycUsbFolder}"` : 'USB Scanner Folder Watch'}
          </button>
          <div className="inline-flex items-center rounded border border-indigo-300 bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setKycFilterMode('magic_color')}
              className={`px-2 py-1 text-[11px] font-bold cursor-pointer ${
                kycFilterMode === 'magic_color' ? 'bg-indigo-600 text-white' : 'text-slate-700'
              }`}
            >
              Magic Color
            </button>
            <button
              type="button"
              onClick={() => setKycFilterMode('bw_sharp')}
              className={`px-2 py-1 text-[11px] font-bold cursor-pointer ${
                kycFilterMode === 'bw_sharp' ? 'bg-slate-900 text-white' : 'text-slate-700'
              }`}
            >
              B&amp;W Sharp
            </button>
          </div>
          {previewUrl && (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 text-emerald-800 font-bold text-[11px]">
              <CheckCircle2 className="w-3.5 h-3.5" />
              KYC Scan Attached for PDF
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleKycPdfAction(role, 'pdf')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            📄 KYC PDF
          </button>
          <button
            type="button"
            onClick={() => void handleKycPdfAction(role, 'print')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            🖨️ Print
          </button>
          <button
            type="button"
            onClick={() => void handleKycPdfAction(role, 'whatsapp')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            💬 WhatsApp PDF
          </button>
          <button
            type="button"
            onClick={() => void handleKycPdfAction(role, 'email')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 text-white font-bold cursor-pointer"
          >
            <Mail className="w-3.5 h-3.5" />
            ✉️ Email PDF
          </button>
        </div>

        {kycScanStatus && (
          <div className="w-full px-3 py-1.5 rounded border border-indigo-300 bg-white text-indigo-950 font-semibold text-[11px]">
            {kycScanStatus}
          </div>
        )}
      </div>
    );
  };

  // ---- PDF GENERATION FOR DRIVER / OWNER / BROKER / LORRY REGISTER SHEETS ----
  const buildSheetPdf = async (
    sheetKind: 'drivers' | 'owners' | 'brokers' | 'vehicles',
    singleProfileId?: string
  ): Promise<GeneratedPdfResult> => {
    if (sheetKind === 'drivers') {
      const list = singleProfileId
        ? filteredDrivers.filter((d) => d.id === singleProfileId)
        : filteredDrivers;
      const single = singleProfileId ? list[0] : undefined;
      return generateFoxproStatementPDF(
        {
          title: single
            ? 'D-R-I-V-E-R   P-R-O-F-I-L-E   /   K-Y-C   S-H-E-E-T'
            : 'D-R-I-V-E-R   R-E-G-I-S-T-E-R   S-H-E-E-T',
          subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Total Drivers: ${list.length}`,
          fileName: single
            ? `Driver_Profile_${single.name.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`
            : `Driver_Register_${todayISO()}.pdf`,
          orientation: 'l',
          ...(single
            ? {
                summaryLines: [
                  { label: 'Driver Name', value: single.name },
                  ...(single.fatherName ? [{ label: 'Father Name', value: single.fatherName }] : []),
                  { label: 'D/L Number', value: single.dlNo },
                  { label: 'D/L Expiry', value: formatDateDDMMYYYY(single.dlExpiry) },
                  { label: 'Phone', value: single.phone || '-' },
                  { label: 'Aadhaar No', value: single.aadhaarNo || '-' },
                  { label: 'PAN No', value: single.panNo || '-' },
                ],
              }
            : {}),
          columns: [
            { label: 'S.NO', widthPct: 6, align: 'center' },
            { label: 'DRIVER NAME / PHONE', widthPct: 24, align: 'left' },
            { label: 'D/L NO / EXPIRY', widthPct: 20, align: 'left' },
            { label: 'AADHAAR / PAN', widthPct: 20, align: 'left' },
            { label: 'BANK ACCOUNT / IFSC', widthPct: 30, align: 'left' },
          ],
          rows: list.map((d, idx) => ({
            line1: [
              String(idx + 1),
              d.name,
              d.dlNo,
              `UID: ${d.aadhaarNo || '-'}`,
              `${d.bankName || '-'} · A/c: ${d.bankAccountNo || '-'}`,
            ],
            line2: [
              '',
              `${d.fatherName ? `S/o ${d.fatherName} · ` : ''}Ph: ${d.phone || '-'} · ${d.address || ''}`,
              `Exp: ${formatDateDDMMYYYY(d.dlExpiry)}`,
              `PAN: ${d.panNo || '-'}`,
              `IFSC: ${d.bankIfsc || '-'}`,
            ],
          })),
        },
        effectiveCompany,
        'l'
      );
    }

    if (sheetKind === 'owners') {
      const list = singleProfileId
        ? filteredOwners.filter((o) => o.id === singleProfileId)
        : filteredOwners;
      const single = singleProfileId ? list[0] : undefined;
      return generateFoxproStatementPDF(
        {
          title: single
            ? 'L-O-R-R-Y   O-W-N-E-R   P-R-O-F-I-L-E   S-H-E-E-T'
            : 'L-O-R-R-Y   O-W-N-E-R   R-E-G-I-S-T-E-R   S-H-E-E-T',
          subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Total Lorry Owners: ${list.length}`,
          fileName: single
            ? `Owner_Profile_${single.name.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`
            : `Lorry_Owner_Register_${todayISO()}.pdf`,
          orientation: 'l',
          ...(single
            ? {
                summaryLines: [
                  { label: 'Owner Name', value: single.name },
                  ...(single.transportName ? [{ label: 'Transport Name', value: single.transportName }] : []),
                  { label: 'Phone', value: single.phone || '-' },
                  { label: 'GSTIN', value: single.gstin || '-' },
                  { label: 'Aadhaar No', value: single.aadhaarNo || '-' },
                  { label: 'PAN No', value: single.pan || '-' },
                  { label: 'Bank Account', value: `${single.bankName || '-'} · ${single.bankAccountNo || '-'}` },
                ],
              }
            : {}),
          columns: [
            { label: 'S.NO', widthPct: 6, align: 'center' },
            { label: 'OWNER NAME / PHONE', widthPct: 24, align: 'left' },
            { label: 'ADDRESS / GSTIN', widthPct: 24, align: 'left' },
            { label: 'AADHAAR / PAN', widthPct: 18, align: 'left' },
            { label: 'BANK ACCOUNT / IFSC', widthPct: 28, align: 'left' },
          ],
          rows: list.map((o, idx) => ({
            line1: [
              String(idx + 1),
              o.name,
              o.address || '-',
              `UID: ${o.aadhaarNo || '-'}`,
              `${o.bankName || '-'} · A/c: ${o.bankAccountNo || '-'}`,
            ],
            line2: [
              '',
              `${o.transportName ? `${o.transportName} · ` : ''}Ph: ${o.phone || '-'}`,
              `GSTIN: ${o.gstin || '-'}`,
              `PAN: ${o.pan || '-'}`,
              `IFSC: ${o.bankIfsc || '-'}`,
            ],
          })),
        },
        effectiveCompany,
        'l'
      );
    }

    if (sheetKind === 'brokers') {
      const list = singleProfileId
        ? filteredBrokers.filter((b) => b.id === singleProfileId)
        : filteredBrokers;
      const single = singleProfileId ? list[0] : undefined;
      return generateFoxproStatementPDF(
        {
          title: single
            ? 'B-R-O-K-E-R   P-R-O-F-I-L-E   /   K-Y-C   S-H-E-E-T'
            : 'B-R-O-K-E-R   R-E-G-I-S-T-E-R   S-H-E-E-T',
          subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Total Brokers: ${list.length}`,
          fileName: single
            ? `Broker_Profile_${single.name.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`
            : `Broker_Register_${todayISO()}.pdf`,
          orientation: 'l',
          ...(single
            ? {
                summaryLines: [
                  { label: 'Broker Name', value: single.name },
                  ...(single.transportName ? [{ label: 'Transport Name', value: single.transportName }] : []),
                  { label: 'Phone', value: single.phone || '-' },
                  { label: 'GST Number', value: single.gstin || '-' },
                  { label: 'Trade License', value: single.tradeLicenseNo || '-' },
                  { label: 'Aadhaar / PAN', value: `${single.aadhaarNo || '-'} / ${single.pan || '-'}` },
                  { label: 'Bank Account', value: `${single.bankName || '-'} · ${single.bankAccountNo || '-'} (${single.bankIfsc || '-'})` },
                ],
              }
            : {}),
          columns: [
            { label: 'S.NO', widthPct: 6, align: 'center' },
            { label: 'BROKER NAME / PHONE', widthPct: 22, align: 'left' },
            { label: 'GST NO / TRADE LICENSE', widthPct: 24, align: 'left' },
            { label: 'AADHAAR / PAN NO', widthPct: 20, align: 'left' },
            { label: 'BANK ACCOUNT / IFSC', widthPct: 28, align: 'left' },
          ],
          rows: list.map((b, idx) => ({
            line1: [
              String(idx + 1),
              b.name,
              `GST: ${b.gstin || '-'}`,
              `UID: ${b.aadhaarNo || '-'}`,
              `${b.bankName || '-'} · A/c: ${b.bankAccountNo || '-'}`,
            ],
            line2: [
              '',
              `${b.transportName ? `${b.transportName} · ` : ''}Ph: ${b.phone || '-'} · ${b.address || ''}`,
              `TL: ${b.tradeLicenseNo || '-'}`,
              `PAN: ${b.pan || '-'}`,
              `IFSC: ${b.bankIfsc || '-'}`,
            ],
          })),
        },
        effectiveCompany,
        'l'
      );
    }

    // Lorry Register (Vehicles)
    const list = singleProfileId
      ? filteredVehicles.filter((v) => v.id === singleProfileId)
      : filteredVehicles;
    const single = singleProfileId ? list[0] : undefined;
    return generateFoxproStatementPDF(
      {
        title: single
          ? 'L-O-R-R-Y   P-R-O-F-I-L-E   S-H-E-E-T'
          : 'L-O-R-R-Y   R-E-G-I-S-T-E-R   S-H-E-E-T',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Total Registered Lorries: ${list.length}`,
        fileName: single
          ? `Lorry_Profile_${single.truckNo.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`
          : `Lorry_Register_${todayISO()}.pdf`,
        orientation: 'l',
        ...(single
          ? {
              summaryLines: [
                { label: 'Truck No', value: single.truckNo },
                { label: 'Owner Name', value: single.ownerName },
                { label: 'Vehicle Type', value: single.vehicleType || '-' },
                { label: 'Owner Phone', value: single.ownerPhone || '-' },
                { label: 'Engine No', value: single.engineNo || '-' },
                { label: 'Chassis No', value: single.chassisNo || '-' },
              ],
            }
          : {}),
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'TRUCK NO / TYPE', widthPct: 22, align: 'left' },
          { label: 'OWNER NAME / PHONE', widthPct: 24, align: 'left' },
          { label: 'ENGINE / CHASSIS NO', widthPct: 20, align: 'left' },
          { label: 'FITNESS / INS / PERMIT / TAX / PUC', widthPct: 28, align: 'left' },
        ],
        rows: list.map((v, idx) => ({
          line1: [
            String(idx + 1),
            `${v.truckNo}${v.vehicleMake ? ` (${v.vehicleMake})` : ''}`,
            v.ownerName,
            `Eng: ${v.engineNo || '-'}`,
            `Fit: ${formatDateDDMMYYYY(v.fitnessExpiry) || '-'} | Ins: ${formatDateDDMMYYYY(v.insuranceExpiry) || '-'}`,
          ],
          line2: [
            '',
            [v.bodyType || v.vehicleType || '-', v.vehicleColor || ''].filter(Boolean).join(' · '),
            `Ph: ${v.ownerPhone || '-'}`,
            `Chs: ${v.chassisNo || '-'}`,
            `Prm: ${formatDateDDMMYYYY(v.permitExpiry) || '-'} | Tax: ${formatDateDDMMYYYY(v.roadTaxExpiry) || '-'} | PUC: ${formatDateDDMMYYYY(v.pucExpiry) || '-'}`,
          ],
        })),
      },
      effectiveCompany,
      'l'
    );
  };

  const handleQuickSwitchPartyRole = async (
    party: Party,
    targetType: 'Customer' | 'Broker' | 'TruckOwner'
  ) => {
    if (readOnly || party.partyType === targetType) return;
    const key = party.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const conflict = fyScopedParties.find(
      (other) =>
        other.id !== party.id &&
        other.partyType === targetType &&
        other.name.trim().toLowerCase().replace(/\s+/g, ' ') === key
    );
    if (conflict) {
      playAlertBeep();
      setStatusMsg(
        `Blocked Role Switch: "${party.name}" already exists under ${targetType} ("${conflict.name}"). Edit or merge duplicates cleanly instead.`
      );
      return;
    }
    await upsertDocument(
      'parties',
      party.id,
      {
        partyType: targetType,
        balanceType: targetType === 'Customer' ? 'Dr' : 'Cr',
      },
      false
    );
    const label =
      targetType === 'Customer'
        ? 'Billing Customer'
        : targetType === 'Broker'
          ? 'Broker'
          : 'Lorry Owner';
    setStatusMsg(`Moved "${party.name}" to ${label}.`);
  };

  const selectedPartyObj = useMemo(
    () => parties.find((p) => p.id === pickerPartyId) || null,
    [parties, pickerPartyId]
  );

  const selectedPartyLedgerData = useMemo(() => {
    if (!selectedPartyObj) return null;
    const fyOpenings = effectiveCompany.fyOpeningBalances?.[normalizeFyLabel(activeFy)] || {};
    const targetKey = selectedPartyObj.name.trim().toLowerCase();
    const cf = fyOpenings[selectedPartyObj.name] || fyOpenings[selectedPartyObj.id];
    const obAmt = cf ? Number(cf.amount || 0) : Number(selectedPartyObj.openingBalance || 0);
    const obType = cf ? cf.balanceType : selectedPartyObj.balanceType || 'Dr';

    const rows: Array<{
      date: string;
      voucherNo: string;
      type: string;
      narration: string;
      debit: number;
      credit: number;
    }> = [];

    if (obAmt > 0) {
      rows.push({
        date: '',
        voucherNo: 'OPENING',
        type: 'Opening',
        narration: `Opening Balance (${activeFy})`,
        debit: obType === 'Dr' ? obAmt : 0,
        credit: obType === 'Cr' ? obAmt : 0,
      });
    }

    invoices
      .filter((inv) => inv.finalized !== false && (inv.partyName || '').trim().toLowerCase() === targetKey)
      .forEach((inv) => {
        const total = Number(inv.grandTotal || 0);
        const isCreditNote = inv.docKind === 'Credit Note';
        rows.push({
          date: inv.invoiceDate || '',
          voucherNo: inv.invoiceNo,
          type: inv.docKind || 'Tax Invoice',
          narration: `Bill ${inv.invoiceNo} · ${(inv.consignmentRows || []).map((r) => r.cnNo).filter(Boolean).join(', ') || 'Freight Billing'}`,
          debit: isCreditNote ? 0 : total,
          credit: isCreditNote ? total : 0,
        });
        if (!isCreditNote && Number(inv.paidAmount || 0) > 0) {
          rows.push({
            date: inv.invoiceDate || '',
            voucherNo: `RCPT-${inv.invoiceNo}`,
            type: 'Receipt',
            narration: `Payment received against ${inv.invoiceNo} (${inv.fullPaymentMode || inv.advanceMode || 'Bank'})`,
            debit: 0,
            credit: Number(inv.paidAmount || 0),
          });
        }
        if (!isCreditNote && Number(inv.tdsAmount || 0) > 0) {
          rows.push({
            date: inv.invoiceDate || '',
            voucherNo: `TDS-${inv.invoiceNo}`,
            type: 'TDS 194C',
            narration: `TDS u/s 194C deducted on ${inv.invoiceNo} (${inv.tdsRatePct || 0}%)`,
            debit: 0,
            credit: Number(inv.tdsAmount || 0),
          });
        }
      });

    const invoiceNoSet = new Set(
      invoices.map((i) => String(i.invoiceNo || '').trim().toUpperCase()).filter(Boolean)
    );
    transactions
      .filter((tx) => {
        if ((tx.partyName || '').trim().toLowerCase() !== targetKey) return false;
        if (tx.txType !== 'Income') return true;
        const refs = new Set<string>([
          ...String(tx.linkedInvoiceNo || '')
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          ...(Array.isArray(tx.extra_data?.linkedInvoiceNos)
            ? (tx.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
            : []),
        ]);
        if (refs.size === 0) return true;
        // Only hide receipt if at least one linked invoice is already shown in the active FY invoice list
        return !Array.from(refs).some((r) => invoiceNoSet.has(r));
      })
      .forEach((tx) => {
        const amt = Number(tx.amount || 0);
        const tds = tx.txType === 'Income' ? Number(tx.tdsAmount || 0) : 0;
        rows.push({
          date: tx.txDate || '',
          voucherNo: tx.txCode || '-',
          type:
            tx.ledgerAccount === 'Party Ledger Receivable (Dr)'
              ? 'Debit (TRN)'
              : tx.ledgerAccount === 'Party Ledger Receipt (Cr)'
                ? 'Credit (TRN)'
                : tx.txType,
          narration: tx.narration || tx.ledgerAccount || tx.txType,
          debit: tx.txType === 'Expense' ? amt : 0,
          credit: tx.txType === 'Income' ? Math.round((amt + tds) * 100) / 100 : 0,
        });
      });

    lorryHires
      .filter(
        (lh) =>
          (lh.ownerName || '').trim().toLowerCase() === targetKey ||
          (lh.brokerName || '').trim().toLowerCase() === targetKey
      )
      .forEach((lh) => {
        rows.push({
          date: lh.cnDate || '',
          voucherNo: `CH-${lh.cnNo}`,
          type: 'Lorry Hire',
          narration: `Lorry ${lh.truckNo} (${lh.fromCity || '-'} -> ${lh.toCity || '-'})`,
          debit: Number(lh.advancePaid || 0) + (lh.balancePaid ? Number(lh.balancePayable || 0) : 0),
          credit: Number(lh.hireAmount || 0),
        });
      });

    rows.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    let runDr = 0;
    let runCr = 0;
    const enriched = rows.map((r) => {
      runDr += r.debit;
      runCr += r.credit;
      return {
        ...r,
        balance: Math.abs(runDr - runCr),
        side: runDr >= runCr ? ('Dr' as const) : ('Cr' as const),
      };
    });
    return {
      openingAmt: Math.round(obAmt * 100) / 100,
      openingSide: obType,
      rows: enriched,
      totalDr: Math.round(runDr * 100) / 100,
      totalCr: Math.round(runCr * 100) / 100,
      closing: Math.round(Math.abs(runDr - runCr) * 100) / 100,
      side: runDr >= runCr ? ('Dr' as const) : ('Cr' as const),
    };
  }, [selectedPartyObj, effectiveCompany.fyOpeningBalances, activeFy, invoices, transactions, lorryHires]);

  const handlePrintSelectedPartyLedger = async (action: 'preview' | 'print' | 'download') => {
    if (!selectedPartyObj || !selectedPartyLedgerData) return;
    const pdf = await generateFoxproStatementPDF(
      {
        title: `T-A-L-L-Y   P-A-R-T-Y   L-E-D-G-E-R   :   ${selectedPartyObj.name.toUpperCase()}`,
        subtitle: `${selectedPartyObj.partyType} · GSTIN: ${selectedPartyObj.gstin || 'Unregd'} · Ph: ${selectedPartyObj.phone || '-'} · FY: ${activeFy}`,
        fileName: `Party_Ledger_${selectedPartyObj.name.replace(/[^a-zA-Z0-9]/g, '_')}_${activeFy.replace(/\s+/g, '_')}.pdf`,
        orientation: 'l',
        summaryLines: [
          { label: 'Party Name', value: selectedPartyObj.name },
          { label: 'Total Debit (₹)', value: formatINR(selectedPartyLedgerData.totalDr) },
          { label: 'Total Credit (₹)', value: formatINR(selectedPartyLedgerData.totalCr) },
          {
            label: 'Closing Balance',
            value: `Rs. ${formatINR(selectedPartyLedgerData.closing)} ${selectedPartyLedgerData.side}`,
          },
        ],
        columns: [
          { label: 'DATE', widthPct: 12, align: 'left' },
          { label: 'VOUCHER NO / TYPE', widthPct: 18, align: 'left' },
          { label: 'PARTICULARS / NARRATION', widthPct: 34, align: 'left' },
          { label: 'DEBIT (DR)', widthPct: 12, align: 'right' },
          { label: 'CREDIT (CR)', widthPct: 12, align: 'right' },
          { label: 'BALANCE', widthPct: 12, align: 'right' },
        ],
        rows: selectedPartyLedgerData.rows.map((r) => ({
          line1: [
            r.date ? formatDateDDMMYYYY(r.date) : 'Opening',
            `${r.voucherNo} (${r.type})`,
            r.narration,
            r.debit > 0 ? formatINR(r.debit) : '-',
            r.credit > 0 ? formatINR(r.credit) : '-',
            `${formatINR(r.balance)} ${r.side}`,
          ],
        })),
        totalsLabel: 'CLOSING BALANCE :',
        totalsLine1: [
          '',
          '',
          '',
          formatINR(selectedPartyLedgerData.totalDr),
          formatINR(selectedPartyLedgerData.totalCr),
          `${formatINR(selectedPartyLedgerData.closing)} ${selectedPartyLedgerData.side}`,
        ],
        totalAmountForWords: selectedPartyLedgerData.closing,
      },
      effectiveCompany,
      'l'
    );
    if (action === 'preview' && onPreviewPdf) onPreviewPdf(pdf, 'Reports_Ledgers');
    else if (action === 'print') printPdfDirect(pdf);
    else downloadPdfDirect(pdf);
  };

  const activeEntityTallyLedger = useMemo<{
    role: LedgerRoleType;
    accountName: string;
    statement: TallyLedgerStatement | null;
    phone?: string;
    email?: string;
  }>(() => {
    let role: LedgerRoleType = 'party';
    let accountName = '';
    let entityId: string | undefined;
    let phone: string | undefined;
    let email: string | undefined;

    if (tab === 'parties') {
      role = 'party';
      const target = selectedPartyObj || parties.find((p) => p.id === editingPartyId);
      accountName = target?.name || pName.trim();
      entityId = target?.id;
      phone = target?.phone || pPhone.trim() || undefined;
      email = target?.email || pEmail.trim() || undefined;
    } else if (tab === 'owners') {
      role = 'owner';
      const target = ownersList.find((o) => o.id === (pickerOwnerId || editingOwnerId));
      accountName = target?.name || oFirstOwner.trim() || oName.trim();
      entityId = target?.id;
      phone = target?.phone || oPhone.trim() || undefined;
      email = target?.email || undefined;
    } else if (tab === 'brokers') {
      role = 'broker';
      const target = brokersList.find((b) => b.id === (pickerBrokerId || editingBrokerId));
      accountName = target?.name || bName.trim();
      entityId = target?.id;
      phone = target?.phone || bPhone.trim() || undefined;
      email = target?.email || undefined;
    } else if (tab === 'vehicles') {
      role = 'vehicle';
      const target = vehicles.find((v) => v.id === (pickerVehicleId || editingVehicleId));
      accountName = target?.truckNo || vTruck.trim().toUpperCase();
      entityId = target?.id;
      phone = target?.ownerPhone || vPhone.trim() || undefined;
    } else {
      role = 'driver';
      const target = drivers.find((d) => d.id === (pickerDriverId || editingDriverId));
      accountName = target?.name || dName.trim();
      entityId = target?.id;
      phone = target?.phone || dPhone.trim() || undefined;
    }

    if (!accountName.trim()) {
      return { role, accountName: '', statement: null, phone, email };
    }

    const statement = computeTallyRoleLedger({
      role,
      accountName,
      entityId,
      fy: activeFy,
      company: effectiveCompany,
      parties,
      consignments,
      invoices,
      lorryHires,
      transactions,
      bankReceipts,
      staffCommissions,
      vehicles,
      drivers,
    });
    return { role, accountName, statement, phone, email };
  }, [
    tab,
    selectedPartyObj,
    parties,
    editingPartyId,
    pName,
    pPhone,
    pEmail,
    ownersList,
    pickerOwnerId,
    editingOwnerId,
    oFirstOwner,
    oName,
    oPhone,
    brokersList,
    pickerBrokerId,
    editingBrokerId,
    bName,
    bPhone,
    vehicles,
    pickerVehicleId,
    editingVehicleId,
    vTruck,
    vPhone,
    drivers,
    pickerDriverId,
    editingDriverId,
    dName,
    dPhone,
    activeFy,
    effectiveCompany,
    consignments,
    invoices,
    lorryHires,
    transactions,
    bankReceipts,
    staffCommissions,
  ]);

  const handleActiveRoleLedgerPdfAction = async (
    action: 'preview' | 'print' | 'download' | 'whatsapp' | 'email'
  ) => {
    const st = activeEntityTallyLedger.statement;
    if (!st) return;
    const roleLabel =
      st.role === 'party'
        ? 'PARTY'
        : st.role === 'owner'
          ? 'LORRY OWNER'
          : st.role === 'broker'
            ? 'BROKER'
            : st.role === 'vehicle'
              ? 'VEHICLE / TRUCK'
              : 'DRIVER';
    const pdf = await generateFoxproStatementPDF(
      {
        title: `T-A-L-L-Y   ${roleLabel}   L-E-D-G-E-R   :   ${st.accountName.toUpperCase()}`,
        subtitle: `FY: ${activeFy} · Trips: ${st.tripCount} · Closing: Rs. ${formatINR(st.closingBalance)} ${st.closingSide}`,
        fileName: `${roleLabel.replace(/\s+/g, '_')}_Ledger_${st.accountName.replace(/[^a-zA-Z0-9]/g, '_')}_${activeFy.replace(/\s+/g, '_')}.pdf`,
        orientation: 'l',
        summaryLines: [
          { label: `${roleLabel} Account`, value: st.accountName },
          { label: 'Yearly Trips', value: String(st.tripCount) },
          { label: 'Opening Balance', value: `Rs. ${formatINR(st.openingAmount)} ${st.openingSide}` },
          { label: 'Total Debit / Credit', value: `Dr ${formatINR(st.totalDr)} / Cr ${formatINR(st.totalCr)}` },
          { label: 'Closing Balance', value: `Rs. ${formatINR(st.closingBalance)} ${st.closingSide}` },
        ],
        columns: [
          { label: 'DATE', widthPct: 11, align: 'left' },
          { label: 'PARTICULARS', widthPct: 33, align: 'left' },
          { label: 'VCH TYPE', widthPct: 12, align: 'left' },
          { label: 'VCH NO.', widthPct: 14, align: 'left' },
          { label: 'DEBIT (₹)', widthPct: 10, align: 'right' },
          { label: 'CREDIT (₹)', widthPct: 10, align: 'right' },
          { label: 'BALANCE', widthPct: 10, align: 'right' },
        ],
        rows: st.rows.map((r) => ({
          line1: [
            r.date ? formatDateDDMMYYYY(r.date) : 'Opening',
            r.particulars || r.narration,
            r.voucherType,
            r.voucherNo || '-',
            r.debit > 0 ? formatINR(r.debit) : '-',
            r.credit > 0 ? formatINR(r.credit) : '-',
            `${formatINR(r.runningBalance)} ${r.runningSide}`,
          ],
          ...(r.narration && r.narration !== r.particulars
            ? { line2: ['', r.narration, '', '', '', '', ''] }
            : {}),
        })),
        totalsLabel: 'CLOSING BALANCE :',
        totalsLine1: [
          '',
          `Total Trips: ${st.tripCount}`,
          '',
          '',
          formatINR(st.totalDr),
          formatINR(st.totalCr),
          `${formatINR(st.closingBalance)} ${st.closingSide}`,
        ],
        totalAmountForWords: st.closingBalance,
      },
      effectiveCompany,
      'l'
    );

    if (action === 'preview') {
      if (onPreviewPdf) onPreviewPdf(pdf, 'Reports_Ledgers');
    } else if (action === 'print') {
      printPdfDirect(pdf);
    } else if (action === 'download') {
      downloadPdfDirect(pdf);
    } else if (action === 'whatsapp' || action === 'email') {
      const res = await sharePdfDirect({
        pdf,
        channel: action,
        phone: activeEntityTallyLedger.phone,
        email: activeEntityTallyLedger.email,
        partyName: st.accountName,
        docNo: activeFy,
        docLabel: `${roleLabel} Tally Ledger`,
        company: effectiveCompany,
      });
      setStatusMsg(res.message);
    }
  };

  const renderActiveRoleTallyLedgerPanel = (roleLabel: string) => {
    const st = activeEntityTallyLedger.statement;
    if (!st) {
      return (
        <div className="bg-slate-50 rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-600 flex items-center justify-between gap-2">
          <span className="font-semibold">
            Select or type any {roleLabel} above to view its live Yearly Trips &amp; Tally Ledger ({activeFy}).
          </span>
        </div>
      );
    }
    return (
      <div className="bg-white rounded-xl border border-blue-200 shadow-sm overflow-hidden">
        <div className="bg-slate-900 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="w-4 h-4 text-amber-300" />
            <span className="font-extrabold">
              Yearly Trips &amp; Tally Ledger ({activeFy}) — {st.accountName}
            </span>
            <span className="px-2 py-0.5 rounded bg-blue-800 text-blue-100 font-mono-num font-bold">
              Trips: {st.tripCount}
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono-num">
              Opening: ₹{formatINR(st.openingAmount)} {st.openingSide}
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-700 text-white font-mono-num font-bold">
              Closing: ₹{formatINR(st.closingBalance)} {st.closingSide}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onPreviewPdf && (
              <button
                type="button"
                onClick={() => void handleActiveRoleLedgerPdfAction('preview')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white text-[#0D47A1] hover:bg-blue-50 text-[11px] font-bold cursor-pointer"
              >
                <Eye className="w-3 h-3" /> Preview Ledger
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleActiveRoleLedgerPdfAction('download')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
            >
              <Download className="w-3 h-3" /> Low-KB PDF
            </button>
            <button
              type="button"
              onClick={() => void handleActiveRoleLedgerPdfAction('print')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold cursor-pointer"
            >
              <Printer className="w-3 h-3" /> Print
            </button>
            <button
              type="button"
              onClick={() => void handleActiveRoleLedgerPdfAction('whatsapp')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 hover:bg-green-700 text-white text-[11px] font-bold cursor-pointer"
            >
              <MessageSquare className="w-3 h-3" /> WhatsApp PDF
            </button>
            <button
              type="button"
              onClick={() => void handleActiveRoleLedgerPdfAction('email')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
            >
              <Mail className="w-3 h-3" /> Email PDF
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-4 py-2 bg-slate-50 border-b border-slate-200 text-xs font-mono-num">
          <div>
            <span className="text-slate-500 font-sans">Gross Trip/Bill: </span>
            <strong className="text-slate-900">₹{formatINR(st.totalGrossAmount)}</strong>
          </div>
          <div>
            <span className="text-slate-500 font-sans">Paid / Adv: </span>
            <strong className="text-emerald-800">₹{formatINR(st.totalAdvanceOrPaid)}</strong>
          </div>
          <div>
            <span className="text-slate-500 font-sans">Total Debit: </span>
            <strong className="text-blue-900">₹{formatINR(st.totalDr)}</strong>
          </div>
          <div>
            <span className="text-slate-500 font-sans">Total Credit: </span>
            <strong className="text-indigo-900">₹{formatINR(st.totalCr)}</strong>
          </div>
        </div>
        <div className="max-h-60 overflow-y-auto overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-slate-100 text-slate-700 sticky top-0 border-b border-slate-200">
              <tr>
                <th className="p-2">Date</th>
                <th className="p-2">Particulars</th>
                <th className="p-2">Vch Type</th>
                <th className="p-2">Vch No.</th>
                <th className="p-2 text-right">Debit (₹)</th>
                <th className="p-2 text-right">Credit (₹)</th>
                <th className="p-2 text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono-num">
              {st.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center font-sans text-slate-500">
                    No ledger entries in {activeFy} for {st.accountName}.
                  </td>
                </tr>
              ) : (
                st.rows.map((r, idx) => (
                  <tr key={`${r.id}_${idx}`} className="hover:bg-blue-50/40">
                    <td className="p-2 whitespace-nowrap">{r.date ? formatDateDDMMYYYY(r.date) : 'OB'}</td>
                    <td className="p-2 font-sans">
                      <div className="font-semibold text-slate-800">{r.particulars}</div>
                      {r.narration && r.narration !== r.particulars && (
                        <div className="text-[11px] text-slate-500">{r.narration}</div>
                      )}
                    </td>
                    <td className="p-2 font-sans text-slate-700">{r.voucherType}</td>
                    <td className="p-2">{r.voucherNo || '-'}</td>
                    <td className="p-2 text-right">{r.debit > 0 ? formatINR(r.debit) : '-'}</td>
                    <td className="p-2 text-right">{r.credit > 0 ? formatINR(r.credit) : '-'}</td>
                    <td className="p-2 text-right font-bold text-slate-900 whitespace-nowrap">
                      {formatINR(r.runningBalance)} {r.runningSide}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const handlePartyMasterAction = async (
    action: 'preview' | 'print' | 'download' | 'whatsapp' | 'email'
  ) => {
    const pdf = await generateFoxproStatementPDF(
      {
        title: `PARTY / CUSTOMER MASTER REGISTER (${filteredParties.length})`,
        subtitle: `Financial Year: ${activeFy} · Printed ${formatDateDDMMYYYY(todayISO())}`,
        fileName: `DRC_Party_Master_${activeFy.replace(/\s+/g, '_')}.pdf`,
        orientation: 'l',
        columns: [
          { label: 'PARTY NAME', widthPct: 30, align: 'left' },
          { label: 'TYPE', widthPct: 12, align: 'left' },
          { label: 'GSTIN / PAN', widthPct: 20, align: 'left' },
          { label: 'PHONE', widthPct: 14, align: 'left' },
          { label: 'CITY / STATE', widthPct: 12, align: 'left' },
          { label: 'BALANCE', widthPct: 12, align: 'right' },
        ],
        rows: filteredParties.slice(0, 500).map((p) => ({
          line1: [
            p.name,
            p.partyType,
            `${p.gstin || '-'} / ${p.pan || '-'}`,
            p.phone || '-',
            p.city || p.stateName || '-',
            `${formatINR(p.currentBalance)} ${p.balanceType}`,
          ],
        })),
      },
      effectiveCompany,
      'l'
    );
    if (action === 'preview' && onPreviewPdf) {
      onPreviewPdf(pdf, 'Reports_Ledgers');
    } else if (action === 'print') {
      printPdfDirect(pdf);
    } else if (action === 'whatsapp' || action === 'email') {
      const shareRes = await sharePdfDirect({
        pdf,
        channel: action,
        phone: selectedPartyObj?.phone || pPhone || undefined,
        email: selectedPartyObj?.email || pEmail || undefined,
        partyName: selectedPartyObj?.name || pName || 'Party Master Register',
        docNo: activeFy,
        docLabel: 'Party Master Register',
        company: effectiveCompany,
      });
      setStatusMsg(shareRes.message);
    } else {
      downloadPdfDirect(pdf);
    }
  };

  const handleSheetAction = async (
    sheetKind: 'drivers' | 'owners' | 'brokers' | 'vehicles',
    action: 'preview' | 'print' | 'download' | 'whatsapp' | 'email',
    singleProfileId?: string
  ) => {
    const resolvedSingleId =
      singleProfileId ||
      (sheetKind === 'owners'
        ? pickerOwnerId || editingOwnerId || undefined
        : sheetKind === 'brokers'
          ? pickerBrokerId || editingBrokerId || undefined
          : sheetKind === 'vehicles'
            ? pickerVehicleId || editingVehicleId || undefined
            : pickerDriverId || editingDriverId || undefined);
    const pdf = await buildSheetPdf(sheetKind, resolvedSingleId);
    if (action === 'preview' && onPreviewPdf) {
      onPreviewPdf(pdf, 'Reports_Ledgers');
    } else if (action === 'print') {
      printPdfDirect(pdf);
    } else if (action === 'whatsapp' || action === 'email') {
      const matchedContact =
        sheetKind === 'owners'
          ? ownersList.find((o) => o.id === resolvedSingleId)
          : sheetKind === 'brokers'
            ? brokersList.find((b) => b.id === resolvedSingleId)
            : undefined;
      const matchedDriver = sheetKind === 'drivers' ? drivers.find((d) => d.id === resolvedSingleId) : undefined;
      const matchedVehicle = sheetKind === 'vehicles' ? vehicles.find((v) => v.id === resolvedSingleId) : undefined;
      const shareRes = await sharePdfDirect({
        pdf,
        channel: action,
        phone: matchedContact?.phone || matchedDriver?.phone || matchedVehicle?.ownerPhone || undefined,
        email: matchedContact?.email || undefined,
        partyName:
          matchedContact?.name ||
          matchedDriver?.name ||
          matchedVehicle?.truckNo ||
          `DRC ${sheetKind.toUpperCase()} Master`,
        docNo: activeFy,
        docLabel: `${sheetKind.toUpperCase()} Master Sheet`,
        company: effectiveCompany,
      });
      setStatusMsg(shareRes.message);
    } else {
      downloadPdfDirect(pdf);
    }
  };

  const renderTopRightSheetButtons = (sheetKind: 'drivers' | 'owners' | 'brokers' | 'vehicles') => {
    const kycRole: KycEntityRole =
      sheetKind === 'owners'
        ? 'Lorry Owner'
        : sheetKind === 'brokers'
          ? 'Broker'
          : sheetKind === 'vehicles'
            ? 'Vehicle'
            : 'Driver';
    const isLocked = blockLocks[sheetKind];
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {!readOnly && (
          <button
            type="submit"
            disabled={isLocked}
            title={
              isLocked
                ? 'Section auto-locked — click Unlock in banner first to edit & save'
                : 'Save changes'
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-extrabold whitespace-nowrap ${
              isLocked
                ? 'bg-slate-600/60 text-slate-300 cursor-not-allowed opacity-70'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer'
            }`}
          >
            {isLocked ? <Lock className="w-3 h-3" /> : <Save className="w-3 h-3" />}
            Save
          </button>
        )}
        <button
          type="button"
          onClick={() => savedListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <Edit3 className="w-3 h-3" />
          Saved List / Rectify
        </button>
        <button
          type="button"
          onClick={() => {
            if (sheetKind === 'owners') resetOwnerForm();
            else if (sheetKind === 'brokers') resetBrokerForm();
            else if (sheetKind === 'vehicles') resetVehicleForm();
            else resetDriverForm();
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <RotateCcw className="w-3 h-3" />
          Clear / Skip
        </button>
        <button
          type="button"
          onClick={() => void handleSheetAction(sheetKind, 'preview')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white text-[#0D47A1] hover:bg-blue-50 text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview
        </button>
        <button
          type="button"
          onClick={() => void handleSheetAction(sheetKind, 'download')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          Low-KB PDF (100-350 KB)
        </button>
        <button
          type="button"
          onClick={() => void handleSheetAction(sheetKind, 'print')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <Printer className="w-3.5 h-3.5" />
          Manual Print
        </button>
        <button
          type="button"
          onClick={() => {
            setScanStudioRole(kycRole);
            setScanStudioOpen(true);
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-extrabold cursor-pointer whitespace-nowrap"
        >
          <ScanLine className="w-3.5 h-3.5" />
          Interactive Scan Studio
        </button>
        <button
          type="button"
          onClick={() => void handleSheetAction(sheetKind, 'whatsapp')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 hover:bg-green-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          WhatsApp PDF
        </button>
        <button
          type="button"
          onClick={() => void handleSheetAction(sheetKind, 'email')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          <Mail className="w-3.5 h-3.5" />
          Email PDF
        </button>
      </div>
    );
  };

  const partyColumns = useMemo<Array<TableColumn<Party>>>(
    () => [
      { key: 'name', header: 'Party Name', cellClassName: 'font-semibold', render: (p) => p.name },
      { key: 'partyType', header: 'Type', render: (p) => p.partyType },
      { key: 'gstin', header: 'GSTIN', cellClassName: 'font-mono-num', render: (p) => p.gstin || '-' },
      { key: 'phone', header: 'Phone', cellClassName: 'font-mono-num', render: (p) => p.phone || '-' },
      {
        key: 'currentBalance',
        header: 'Current Balance (₹)',
        align: 'right',
        cellClassName: 'font-mono-num font-bold',
        render: (p) => `${formatINR(p.currentBalance)} ${p.balanceType}`,
      },
      {
        key: 'action',
        header: 'Action & Role Switch',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1',
        render: (p) =>
          readOnly ? (
            <span className="text-[10px] font-bold text-slate-400">View</span>
          ) : (
            <div className="inline-flex flex-wrap items-center justify-end gap-1">
              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[10px] font-bold">
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(p, 'Customer')}
                  disabled={p.partyType === 'Customer'}
                  title="Switch to Customer / Billing Party"
                  className={`px-1.5 py-0.5 rounded cursor-pointer ${
                    p.partyType === 'Customer'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-700 hover:bg-emerald-100'
                  }`}
                >
                  ⇄ Customer
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(p, 'Broker')}
                  disabled={p.partyType === 'Broker'}
                  title="Switch to Broker"
                  className={`px-1.5 py-0.5 rounded cursor-pointer ${
                    p.partyType === 'Broker'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-indigo-100'
                  }`}
                >
                  Broker
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(p, 'TruckOwner')}
                  disabled={p.partyType === 'TruckOwner'}
                  title="Switch to Lorry Owner"
                  className={`px-1.5 py-0.5 rounded cursor-pointer ${
                    p.partyType === 'TruckOwner'
                      ? 'bg-amber-600 text-white'
                      : 'text-slate-700 hover:bg-amber-100'
                  }`}
                >
                  Owner
                </button>
              </span>
              <button
                type="button"
                onClick={() => loadPartyForEdit(p)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
                title="Edit Party"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  const refs = countMasterEntityReferences({
                    kind: 'party',
                    name: p.name,
                    consignments,
                    invoices,
                    lorryHires,
                    transactions,
                    vehicles,
                  });
                  onShowConfirm({
                    title: `Delete Party ${p.name}?`,
                    description: refs.total > 0
                      ? `Remove ${p.name} from Master Directory? ${refs.summaryText}`
                      : `Remove ${p.name} from Master Directory?`,
                    confirmLabel: 'Delete',
                    variant: 'danger',
                    onConfirm: () => removeDocument('parties', p.id),
                  });
                }}
                className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onShowConfirm, readOnly]
  );

  const ownerColumns = useMemo<Array<TableColumn<Party>>>(
    () => [
      {
        key: 'name',
        header: '1st / 2nd Owner & Transport',
        cellClassName: 'font-bold text-blue-900',
        render: (o) => (
          <div>
            <div>{o.firstOwnerName || o.name}</div>
            {o.transportName && (
              <div className="text-[11px] font-semibold text-indigo-700">Transport: {o.transportName}</div>
            )}
            {o.secondOwnerName && (
              <div className="text-[11px] font-semibold text-slate-600">2nd: {o.secondOwnerName}</div>
            )}
            {(o.deedNo || o.deedDate) && (
              <div className="text-[10px] font-mono-num text-amber-800">
                Deed: {o.deedNo || '-'}{o.deedDate ? ` · ${formatDateDDMMYYYY(o.deedDate)}` : ''}
              </div>
            )}
          </div>
        ),
      },
      { key: 'phone', header: 'Phone', cellClassName: 'font-mono-num', render: (o) => o.phone || '-' },
      {
        key: 'kyc',
        header: 'Aadhaar / PAN / GSTIN',
        cellClassName: 'font-mono-num text-[11px]',
        render: (o) => (
          <div>
            <div>UID: {o.aadhaarNo || '-'}</div>
            <div className="text-slate-500">PAN: {o.pan || '-'} · GST: {o.gstin || '-'}</div>
          </div>
        ),
      },
      {
        key: 'bank',
        header: 'Bank Account',
        cellClassName: 'text-[11px]',
        render: (o) => (
          <div>
            <div className="font-semibold">{o.bankName || '-'}</div>
            <div className="font-mono-num text-slate-500">
              A/c: {o.bankAccountNo || '-'} · {o.bankIfsc || '-'}
            </div>
          </div>
        ),
      },
      {
        key: 'action',
        header: 'Profile & Role Switch',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1',
        render: (o) => (
          <div className="inline-flex flex-wrap items-center justify-end gap-1">
            {!readOnly && (
              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[10px] font-bold">
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(o, 'Customer')}
                  className="px-1.5 py-0.5 rounded text-slate-700 hover:bg-emerald-100 cursor-pointer"
                >
                  ⇄ Customer
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(o, 'Broker')}
                  className="px-1.5 py-0.5 rounded text-slate-700 hover:bg-indigo-100 cursor-pointer"
                >
                  Broker
                </button>
                <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white">Owner</span>
              </span>
            )}
            {!readOnly && (
              <button
                type="button"
                onClick={() => loadOwnerForEdit(o)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Lorry Owner', 'pdf', { party: o })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
              title="Generate Pure Binary Owner KYC PDF"
            >
              <FileText className="w-3 h-3" />
              KYC PDF
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Lorry Owner', 'print', { party: o })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              title="Print Owner KYC PDF"
            >
              <Printer className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Lorry Owner', 'whatsapp', { party: o })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold cursor-pointer"
              title="WhatsApp Pure Binary Owner KYC PDF"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Lorry Owner', 'email', { party: o })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer"
              title="Email Pure Binary Owner KYC PDF"
            >
              <Mail className="w-3 h-3" />
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  const refs = countMasterEntityReferences({
                    kind: 'owner',
                    name: o.name,
                    consignments,
                    invoices,
                    lorryHires,
                    transactions,
                    vehicles,
                  });
                  onShowConfirm({
                    title: `Delete Lorry Owner ${o.name}?`,
                    description: refs.total > 0
                      ? `Remove ${o.name} from Lorry Owner Master? ${refs.summaryText}`
                      : `Remove ${o.name} from Lorry Owner Master?`,
                    confirmLabel: 'Delete',
                    variant: 'danger',
                    onConfirm: () => removeDocument('parties', o.id),
                  });
                }}
                className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onShowConfirm, onPreviewPdf, readOnly]
  );

  const brokerColumns = useMemo<Array<TableColumn<Party>>>(
    () => [
      {
        key: 'name',
        header: 'Broker & Transport Name',
        cellClassName: 'font-bold text-blue-900',
        render: (b) => (
          <div>
            <div>{b.name}</div>
            {b.transportName && (
              <div className="text-[11px] font-semibold text-indigo-700">{b.transportName}</div>
            )}
          </div>
        ),
      },
      { key: 'phone', header: 'Phone', cellClassName: 'font-mono-num', render: (b) => b.phone || '-' },
      {
        key: 'gstTrade',
        header: 'GST No & Trade License',
        cellClassName: 'font-mono-num text-[11px]',
        render: (b) => (
          <div>
            <div className="font-bold text-slate-800">GST: {b.gstin || '-'}</div>
            <div className="text-slate-600">Trade Lic: {b.tradeLicenseNo || '-'}</div>
          </div>
        ),
      },
      {
        key: 'kyc',
        header: 'Aadhaar & PAN',
        cellClassName: 'font-mono-num text-[11px]',
        render: (b) => (
          <div>
            <div>UID: {b.aadhaarNo || '-'}</div>
            <div className="text-slate-500">PAN: {b.pan || '-'}</div>
          </div>
        ),
      },
      {
        key: 'bank',
        header: 'Bank Account',
        cellClassName: 'text-[11px]',
        render: (b) => (
          <div>
            <div className="font-semibold">{b.bankName || '-'}</div>
            <div className="font-mono-num text-slate-500">
              A/c: {b.bankAccountNo || '-'} · {b.bankIfsc || '-'}
            </div>
          </div>
        ),
      },
      {
        key: 'action',
        header: 'Profile & Role Switch',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1',
        render: (b) => (
          <div className="inline-flex flex-wrap items-center justify-end gap-1">
            {!readOnly && (
              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[10px] font-bold">
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(b, 'Customer')}
                  className="px-1.5 py-0.5 rounded text-slate-700 hover:bg-emerald-100 cursor-pointer"
                >
                  ⇄ Customer
                </button>
                <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white">Broker</span>
                <button
                  type="button"
                  onClick={() => void handleQuickSwitchPartyRole(b, 'TruckOwner')}
                  className="px-1.5 py-0.5 rounded text-slate-700 hover:bg-amber-100 cursor-pointer"
                >
                  Owner
                </button>
              </span>
            )}
            {!readOnly && (
              <button
                type="button"
                onClick={() => loadBrokerForEdit(b)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Broker', 'pdf', { party: b })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
              title="Generate Pure Binary Broker KYC PDF"
            >
              <FileText className="w-3 h-3" />
              KYC PDF
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Broker', 'print', { party: b })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              title="Print Broker KYC PDF"
            >
              <Printer className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Broker', 'whatsapp', { party: b })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold cursor-pointer"
              title="WhatsApp Pure Binary Broker KYC PDF"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Broker', 'email', { party: b })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer"
              title="Email Pure Binary Broker KYC PDF"
            >
              <Mail className="w-3 h-3" />
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  const refs = countMasterEntityReferences({
                    kind: 'broker',
                    name: b.name,
                    consignments,
                    invoices,
                    lorryHires,
                    transactions,
                    vehicles,
                  });
                  onShowConfirm({
                    title: `Delete Broker ${b.name}?`,
                    description: refs.total > 0
                      ? `Remove ${b.name} from Broker Master? ${refs.summaryText}`
                      : `Remove ${b.name} from Broker Master?`,
                    confirmLabel: 'Delete',
                    variant: 'danger',
                    onConfirm: () => removeDocument('parties', b.id),
                  });
                }}
                className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onShowConfirm, onPreviewPdf, readOnly]
  );

  const vehicleColumns = useMemo<Array<TableColumn<Vehicle>>>(
    () => [
      {
        key: 'truckNo',
        header: 'Truck No & Specs',
        render: (v) => (
          <div>
            <div className="font-mono-num font-bold text-blue-800">{v.truckNo}</div>
            {(v.vehicleMake || v.bodyType || v.vehicleColor) && (
              <div className="text-[11px] text-slate-600">
                {[v.vehicleMake, v.bodyType || v.vehicleType, v.vehicleColor].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
        ),
      },
      { key: 'ownerName', header: 'Owner', render: (v) => v.ownerName },
      { key: 'fitness', header: 'Fitness', render: (v) => renderExpiryStatus(v.fitnessExpiry) },
      { key: 'insurance', header: 'Insurance', render: (v) => renderExpiryStatus(v.insuranceExpiry) },
      { key: 'permit', header: 'Permit', render: (v) => renderExpiryStatus(v.permitExpiry) },
      { key: 'roadTax', header: 'Road Tax', render: (v) => renderExpiryStatus(v.roadTaxExpiry) },
      { key: 'puc', header: 'PUC', render: (v) => renderExpiryStatus(v.pucExpiry) },
      {
        key: 'action',
        header: 'Profile & Actions',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1',
        render: (v) => (
          <>
            {!readOnly && (
              <button
                type="button"
                onClick={() => loadVehicleForEdit(v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Vehicle', 'pdf', { vehicle: v })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
              title="Generate Pure Binary Vehicle KYC PDF"
            >
              <FileText className="w-3 h-3" />
              KYC PDF
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Vehicle', 'print', { vehicle: v })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              title="Print Vehicle KYC PDF"
            >
              <Printer className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Vehicle', 'whatsapp', { vehicle: v })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold cursor-pointer"
              title="WhatsApp Pure Binary Vehicle KYC PDF"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Vehicle', 'email', { vehicle: v })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer"
              title="Email Pure Binary Vehicle KYC PDF"
            >
              <Mail className="w-3 h-3" />
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  const refs = countMasterEntityReferences({
                    kind: 'vehicle',
                    name: v.ownerName,
                    truckNo: v.truckNo,
                    consignments,
                    invoices,
                    lorryHires,
                    transactions,
                    vehicles,
                  });
                  onShowConfirm({
                    title: `Delete Vehicle ${v.truckNo}?`,
                    description: refs.total > 0
                      ? `Remove ${v.truckNo} from Fleet Master? ${refs.summaryText}`
                      : `Remove ${v.truckNo} from Fleet Master?`,
                    confirmLabel: 'Delete',
                    variant: 'danger',
                    onConfirm: () => removeDocument('vehicles', v.id),
                  });
                }}
                className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onShowConfirm, onPreviewPdf, readOnly]
  );

  const driverColumns = useMemo<Array<TableColumn<Driver>>>(
    () => [
      {
        key: 'name',
        header: 'Driver & Father Name',
        cellClassName: 'font-semibold',
        render: (d) => (
          <div>
            <div className="font-bold text-slate-900">{d.name}</div>
            {d.fatherName && <div className="text-[11px] text-slate-600">S/o {d.fatherName}</div>}
          </div>
        ),
      },
      { key: 'dlNo', header: 'D/L Number', cellClassName: 'font-mono-num', render: (d) => d.dlNo },
      { key: 'dlStatus', header: 'D/L Status', render: (d) => renderExpiryStatus(d.dlExpiry) },
      {
        key: 'kyc',
        header: 'Aadhaar / PAN / Bank',
        cellClassName: 'font-mono-num text-[11px]',
        render: (d) => (
          <div>
            <div>UID: {d.aadhaarNo || '-'} · PAN: {d.panNo || '-'}</div>
            <div className="text-slate-500">{d.bankName || '-'} · A/c: {d.bankAccountNo || '-'}</div>
          </div>
        ),
      },
      { key: 'phone', header: 'Phone', cellClassName: 'font-mono-num', render: (d) => d.phone || '-' },
      {
        key: 'action',
        header: 'Profile & Actions',
        align: 'right',
        cellClassName: 'whitespace-nowrap space-x-1',
        render: (d) => (
          <>
            {!readOnly && (
              <button
                type="button"
                onClick={() => loadDriverForEdit(d)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Driver', 'pdf', { driver: d })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
              title="Generate Pure Binary Driver KYC PDF"
            >
              <FileText className="w-3 h-3" />
              KYC PDF
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Driver', 'print', { driver: d })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
              title="Print Driver KYC PDF"
            >
              <Printer className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Driver', 'whatsapp', { driver: d })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold cursor-pointer"
              title="WhatsApp Pure Binary Driver KYC PDF"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleKycPdfAction('Driver', 'email', { driver: d })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer"
              title="Email Pure Binary Driver KYC PDF"
            >
              <Mail className="w-3 h-3" />
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  const refs = countMasterEntityReferences({
                    kind: 'driver',
                    name: d.name,
                    dlNo: d.dlNo,
                    consignments,
                    invoices,
                    lorryHires,
                    transactions,
                    vehicles,
                  });
                  onShowConfirm({
                    title: `Delete Driver ${d.name}?`,
                    description: refs.total > 0
                      ? `Remove ${d.name} from Driver Master? ${refs.summaryText}`
                      : `Remove ${d.name} from Driver Master?`,
                    confirmLabel: 'Delete',
                    variant: 'danger',
                    onConfirm: () => removeDocument('drivers', d.id),
                  });
                }}
                className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onShowConfirm, onPreviewPdf, readOnly]
  );

  return (
    <div className="space-y-4 drc-sheet-master rounded-xl p-2 sm:p-3">
      <input
        ref={kycFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleScanKycDocument(e.target.files?.[0], kycTargetRoleRef.current);
          e.target.value = '';
        }}
      />
      {dedicatedSheet ? (
        <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-extrabold uppercase">
              {tab === 'owners'
                ? 'OWNER.DBF · Separate Owner Details & Table'
                : tab === 'drivers'
                ? 'DRIVER.DBF · Separate Drivers Details & Table'
                : tab === 'brokers'
                ? 'BROKER.DBF · Separate Brokers Details & Table'
                : tab === 'vehicles'
                ? 'VEHICLE.DBF · Separate Vehicle Details & Table'
                : 'PARTY.DBF · Separate Party Master & Table'}
            </span>
            {onShowAllSheets && (
              <button
                type="button"
                onClick={onShowAllSheets}
                className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold cursor-pointer"
              >
                Show All 5 Master Tabs
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5 text-amber-200" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter separate table..."
              className="px-2.5 py-1 rounded-lg bg-white text-slate-900 text-xs w-48 focus:outline-none focus:ring-2 focus:ring-amber-300"
            />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTab('parties')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  tab === 'parties' ? 'bg-[#0D47A1] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Users className="w-4 h-4" />
                Parties &amp; Ledgers ({customerPartiesList.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('owners')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  tab === 'owners' ? 'bg-[#0D47A1] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <UserCog className="w-4 h-4" />
                Owner Details ({ownersList.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('brokers')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  tab === 'brokers' ? 'bg-[#0D47A1] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Briefcase className="w-4 h-4" />
                Brokers Details ({brokersList.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('vehicles')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  tab === 'vehicles' ? 'bg-[#0D47A1] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Truck className="w-4 h-4" />
                Vehicle Details ({vehicles.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('drivers')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  tab === 'drivers' ? 'bg-[#0D47A1] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <UserCheck className="w-4 h-4" />
                Drivers Details ({drivers.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5 pr-1">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter table..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs w-44 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          {/* Unified Master Sequence Strip + Auto-Lock Sheet Control */}
          <div className="bg-blue-50/80 border border-blue-200 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-extrabold text-blue-950 mr-1">Separate DBF Tables:</span>
              {([
                { id: 'owners', label: '1. Owner Details (OWNER.DBF)' },
                { id: 'drivers', label: '2. Drivers Details (DRIVER.DBF)' },
                { id: 'vehicles', label: '3. Vehicle Details (VEHICLE.DBF)' },
                { id: 'brokers', label: '4. Brokers Details (BROKER.DBF)' },
              ] as Array<{ id: 'owners' | 'drivers' | 'vehicles' | 'brokers'; label: string }>).map((step, idx) => (
                <React.Fragment key={step.id}>
                  {idx > 0 && <span className="text-slate-400 font-bold">&middot;</span>}
                  <button
                    type="button"
                    onClick={() => setTab(step.id)}
                    className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                      tab === step.id
                        ? 'bg-[#0D47A1] text-white'
                        : 'bg-white border border-blue-200 text-blue-900 hover:bg-blue-100'
                    }`}
                  >
                    {step.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
        {tab !== 'parties' && (
          <button
            type="button"
            onClick={() =>
              setBlockLocks((prev) => ({
                ...prev,
                [tab]: !prev[tab as 'owners' | 'brokers' | 'vehicles' | 'drivers'],
              }))
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded font-extrabold cursor-pointer ${
              blockLocks[tab as 'owners' | 'brokers' | 'vehicles' | 'drivers']
                ? 'bg-amber-100 border border-amber-300 text-amber-900 hover:bg-amber-200'
                : 'bg-emerald-100 border border-emerald-300 text-emerald-900 hover:bg-emerald-200'
            }`}
          >
            {blockLocks[tab as 'owners' | 'brokers' | 'vehicles' | 'drivers'] ? (
              <>
                <Lock className="w-3.5 h-3.5" />
                Auto-Locked &middot; Click to Unlock
              </>
            ) : (
              <>
                <Unlock className="w-3.5 h-3.5" />
                Unlocked &middot; Click to Auto-Lock
              </>
            )}
          </button>
        )}
      </div>
        </>
      )}

      {statusMsg && (() => {
        const isBlocked = /^Blocked\b|^Duplicate\b/i.test(statusMsg);
        return (
          <div
            className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center justify-between gap-2 ${
              isBlocked
                ? 'bg-red-50 border border-red-300 text-red-900'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-900'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {isBlocked ? (
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              {statusMsg}
            </span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className={isBlocked ? 'text-red-700 hover:text-red-950 cursor-pointer' : 'text-emerald-700 hover:text-emerald-950 cursor-pointer'}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })()}

      {/* PARTIES */}
      {tab === 'parties' && (
        <div className="space-y-4">
          {/* Top Full-Width Select Dropdown or Type to Search + Clean Brokers Control */}
          <div className="bg-white rounded-xl border border-blue-200 shadow-sm p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-blue-950 flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-700" />
                <span>Select Party from Dropdown or Type to Search ({activePartyDirectory.length})</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPartyFilterMode((m) => (m === 'customers' ? 'all' : 'customers'))}
                  className={`px-2.5 py-1 rounded text-[11px] font-bold border cursor-pointer ${
                    partyFilterMode === 'customers'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : 'bg-slate-100 border-slate-300 text-slate-700'
                  }`}
                >
                  {partyFilterMode === 'customers'
                    ? `Customers / Consignors (${customerPartiesList.length})`
                    : `All Categories (${parties.length})`}
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    disabled={cleaningParties}
                    onClick={() => void handleSeparatePartiesInline()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="w-3 h-3" />
                    {cleaningParties
                      ? 'Cleaning...'
                      : `Clean / Separate Brokers${
                          partySeparationPreview.brokersSeparated + partySeparationPreview.ownersSeparated > 0
                            ? ` (${partySeparationPreview.brokersSeparated + partySeparationPreview.ownersSeparated})`
                            : ''
                        }`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={resetPartyForm}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Clear / Skip
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={resetPartyForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add New Party
                  </button>
                )}
              </div>
            </div>

            <RichEntityPicker<Party>
              ariaLabel="Select Party or Type to Search"
              value={pickerPartyText}
              selectedId={pickerPartyId}
              onChangeText={(txt) => {
                setPickerPartyText(txt);
                if (!txt) setPickerPartyId('');
              }}
              onSelectEntity={(party) => loadPartyForEdit(party)}
              items={activePartyDirectory}
              getId={(p) => p.id}
              getValue={(p) => p.name}
              getSearchText={(p) =>
                `${p.name} ${p.gstin || ''} ${p.pan || ''} ${p.phone || ''} ${p.address || ''}`
              }
              renderTitle={(p) => p.name}
              renderDetails={(p) => formatPartyDetailsLine(p)}
              renderBadge={(p) => p.partyType}
              placeholder="Click to browse full Customer list or type Name / GSTIN / City / Phone..."
              quickPreview={
                selectedPartyObj && (
                  <div className="space-y-2">
                    <EntityQuickPreviewCard kind="party" party={selectedPartyObj} />
                    {selectedPartyLedgerData && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-extrabold text-slate-900 flex flex-wrap items-center gap-2">
                            <FileText className="w-4 h-4 text-blue-700" />
                            <span>
                              Party Ledger ({activeFy}):{' '}
                              <span className="text-blue-800">{selectedPartyObj.name}</span>
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-mono-num text-[11px]">
                              Opening: ₹{formatINR(selectedPartyLedgerData.openingAmt)} {selectedPartyLedgerData.openingSide}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-mono-num text-[11px]">
                              Dr: ₹{formatINR(selectedPartyLedgerData.totalDr)}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 font-mono-num text-[11px]">
                              Cr: ₹{formatINR(selectedPartyLedgerData.totalCr)}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-mono-num text-[11px]">
                              Closing: ₹{formatINR(selectedPartyLedgerData.closing)} {selectedPartyLedgerData.side}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {onPreviewPdf && (
                              <button
                                type="button"
                                onClick={() => void handlePrintSelectedPartyLedger('preview')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                              >
                                <Eye className="w-3 h-3" /> Preview Ledger
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handlePrintSelectedPartyLedger('print')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold cursor-pointer"
                            >
                              <Printer className="w-3 h-3" /> Print Ledger
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePrintSelectedPartyLedger('download')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                            >
                              <Download className="w-3 h-3" /> Low-MB Ledger PDF
                            </button>
                          </div>
                        </div>
                        {selectedPartyLedgerData.rows.length > 0 && (
                          <div className="max-h-40 overflow-y-auto bg-white border border-slate-200 rounded">
                            <table className="w-full text-[11px] text-left border-collapse">
                              <thead className="bg-slate-100 text-slate-700 sticky top-0">
                                <tr>
                                  <th className="p-1.5">Date</th>
                                  <th className="p-1.5">Voucher</th>
                                  <th className="p-1.5">Particulars</th>
                                  <th className="p-1.5 text-right">Debit</th>
                                  <th className="p-1.5 text-right">Credit</th>
                                  <th className="p-1.5 text-right">Balance</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 font-mono-num">
                                {selectedPartyLedgerData.rows.map((r, i) => (
                                  <tr key={`${r.voucherNo}_${i}`}>
                                    <td className="p-1.5">{r.date ? formatDateDDMMYYYY(r.date) : 'OB'}</td>
                                    <td className="p-1.5 font-sans font-semibold">{r.voucherNo}</td>
                                    <td className="p-1.5 font-sans text-slate-600">{r.narration}</td>
                                    <td className="p-1.5 text-right">{r.debit > 0 ? formatINR(r.debit) : '-'}</td>
                                    <td className="p-1.5 text-right">{r.credit > 0 ? formatINR(r.credit) : '-'}</td>
                                    <td className="p-1.5 text-right font-bold">
                                      {formatINR(r.balance)} {r.side}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              }
            />
          </div>

          <form
            onSubmit={handleSaveParty}
            className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden"
          >
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
              <span>
                {editingPartyId ? `Edit Party: ${pName}` : 'Add Party / Customer / Consignor / Consignee'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="inline-flex items-center gap-1 bg-white/15 px-2 py-0.5 rounded">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
                  {Math.max(0, parties.length - contactHealth.length)} Verified
                </span>
                {!readOnly && (
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold cursor-pointer"
                  >
                    <Save className="w-3 h-3" /> Save
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => savedListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold cursor-pointer"
                >
                  <Edit3 className="w-3 h-3" /> Saved List / Rectify
                </button>
                <button
                  type="button"
                  onClick={resetPartyForm}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/15 hover:bg-white/25 text-white font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Clear / Skip
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartyMasterAction('preview')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white text-[#0D47A1] hover:bg-blue-50 font-bold cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> Preview
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartyMasterAction('download')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                >
                  <Download className="w-3 h-3" /> Low-KB PDF (100-350 KB)
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartyMasterAction('print')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/15 hover:bg-white/25 text-white font-bold cursor-pointer"
                >
                  <Printer className="w-3 h-3" /> Manual Print
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanStudioRole('Party');
                    setScanStudioOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold cursor-pointer"
                >
                  <ScanLine className="w-3 h-3" /> Interactive Scan Studio
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartyMasterAction('whatsapp')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 hover:bg-green-700 text-white font-bold cursor-pointer"
                >
                  <MessageSquare className="w-3 h-3" /> WhatsApp PDF
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartyMasterAction('email')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer"
                >
                  <Mail className="w-3 h-3" /> Email PDF
                </button>
              </div>
            </div>
            {pContactWarn && (
              <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-red-50 border border-red-300 text-xs font-bold text-red-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{pContactWarn}</span>
              </div>
            )}
            <div className="p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Party Code</label>
                <input
                  type="text"
                  value={pCode}
                  onChange={(e) => setPCode(e.target.value.toUpperCase())}
                  placeholder="PTY-001"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Party Name *</label>
                <input
                  type="text"
                  required
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Category</label>
                <SearchableSelect
                  ariaLabel="Party Category"
                  value={pType}
                  onChange={(val) => setPType(val as Party['partyType'])}
                  options={[
                    { value: 'Broker', label: 'Broker' },
                    { value: 'Consignee', label: 'Consignee' },
                    { value: 'Consignor', label: 'Consignor' },
                    { value: 'Customer', label: 'Customer (Billing)' },
                    { value: 'TruckOwner', label: 'Truck Owner' },
                    { value: 'Vendor', label: 'Vendor / Fuel' },
                  ]}
                  triggerClassName="!py-1.5"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Contact Person</label>
                <input
                  type="text"
                  value={pContactPerson}
                  onChange={(e) => setPContactPerson(e.target.value)}
                  placeholder="Account / Dispatch Head"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">WhatsApp / Mobile No</label>
                <input
                  type="text"
                  value={pPhone}
                  onChange={(e) => {
                    setPPhone(e.target.value);
                    const g = validateAndNormalizeContact({
                      phone: e.target.value,
                      email: pEmail,
                      gstin: pGstin,
                      pan: pPan,
                    });
                    setPContactWarn(g.warnings.length > 0 ? g.warnings.join(' · ') : null);
                  }}
                  placeholder="10-digit WhatsApp mobile"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Party Email Address</label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="email"
                    value={pEmail}
                    onChange={(e) => {
                      setPEmail(e.target.value);
                      const g = validateAndNormalizeContact({
                        phone: pPhone,
                        email: e.target.value,
                        gstin: pGstin,
                        pan: pPan,
                      });
                      setPContactWarn(g.warnings.length > 0 ? g.warnings.join(' · ') : null);
                    }}
                    placeholder="accounts@party.com"
                    className="w-full pl-8 pr-2.5 py-1.5 rounded border border-slate-300"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Follow-Up Channel</label>
                <SearchableSelect
                  ariaLabel="Preferred Follow-Up Channel"
                  value={pPreferredChannel}
                  onChange={(val) =>
                    setPPreferredChannel(val as 'WhatsApp Only' | 'Email Only' | 'Both')
                  }
                  options={[
                    { value: 'Both', label: 'Both (WhatsApp + Email)' },
                    { value: 'Email Only', label: 'Email Only' },
                    { value: 'WhatsApp Only', label: 'WhatsApp Only' },
                  ]}
                  triggerClassName="!py-1.5 !font-semibold"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Address (Auto-fills PIN &amp; Country)</label>
                <input
                  type="text"
                  value={pAddr}
                  onChange={(e) => {
                    const nextAddr = e.target.value;
                    setPAddr(nextAddr);
                    if (!pGstin.trim()) {
                      const inf = inferGstStateCodeAndName({ address: nextAddr });
                      if (inf.code) {
                        setPStateCode(inf.code);
                        setPStateName(inf.name);
                      }
                    }
                  }}
                  placeholder="e.g. Baranagar, Kolkata / Petrapole / Dhaka / Birgunj / Thimphu"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <PinCountryInputs
                  labelPrefix="Party"
                  pinCode={pPinCode}
                  country={pCountry}
                  onPinChange={setPPinCode}
                  onCountryChange={setPCountry}
                  compact
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">City / Town</label>
                <input
                  type="text"
                  value={pCity}
                  onChange={(e) => setPCity(e.target.value)}
                  placeholder="Kolkata / Siliguri"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">GST State Code (01–38)</label>
                <SearchableSelect
                  ariaLabel="Party GST State Code"
                  value={pStateCode}
                  onChange={(code) => {
                    setPStateCode(code);
                    const opt = GST_STATE_CODE_OPTIONS.find((s) => s.code === code);
                    setPStateName(opt?.name || '');
                  }}
                  options={GST_STATE_CODE_OPTIONS.map((s) => ({
                    value: s.code,
                    label: s.label,
                  }))}
                  triggerClassName="!py-1.5 !font-mono-num"
                />
              </div>
              <div>
                <GstinInputField
                  label="GSTIN"
                  value={pGstin}
                  onChange={(val) => {
                    setPGstin(val);
                    const inf = inferGstStateCodeAndName({ gstin: val, address: pAddr });
                    if (inf.code) {
                      setPStateCode(inf.code);
                      setPStateName(inf.name);
                    }
                  }}
                  placeholder="15-char GSTIN (optional)"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">PAN Number</label>
                <input
                  type="text"
                  value={pPan}
                  onChange={(e) => setPPan(e.target.value.toUpperCase())}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Opening Balance (₹)</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    value={pOpening}
                    onChange={(e) => setPOpening(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                  <div className="w-[74px] shrink-0">
                    <SearchableSelect
                      ariaLabel="Opening Balance Type"
                      value={pBalType}
                      onChange={(val) => setPBalType(val as 'Dr' | 'Cr')}
                      options={[
                        { value: 'Cr', label: 'Cr' },
                        { value: 'Dr', label: 'Dr' },
                      ]}
                      triggerClassName="!py-1.5"
                    />
                  </div>
                </div>
              </div>
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              {editingPartyId && (
                <button
                  type="button"
                  onClick={resetPartyForm}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
              <button
                type="submit"
                disabled={readOnly}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {editingPartyId ? 'Update Party' : 'Save Party'}
              </button>
            </div>
          </form>

          {renderActiveRoleTallyLedgerPanel('Party / Customer')}

          <div ref={savedListRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredParties}
              columns={partyColumns}
              getRowId={(p) => p.id}
              defaultPageSize={50}
              emptyMessage="No parties matching search."
            />
          </div>
        </div>
      )}

      {/* LORRY OWNERS SHEET WITH TOP-RIGHT PRINT PREVIEW / PRINT OUT / DOWNLOAD PDF */}
      {tab === 'owners' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-amber-200 shadow-sm p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
                <UserCog className="w-4 h-4 text-amber-700" />
                Select Lorry Owner from Dropdown or Type to Search ({ownersList.length})
              </span>
              {!readOnly && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={resetOwnerForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Clear / Skip
                  </button>
                  <button
                    type="button"
                    onClick={resetOwnerForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add New Lorry Owner
                  </button>
                </div>
              )}
            </div>
            <RichEntityPicker<Party>
              ariaLabel="Select Lorry Owner or Type to Search"
              value={pickerOwnerText}
              selectedId={pickerOwnerId}
              onChangeText={(txt) => {
                setPickerOwnerText(txt);
                if (!txt) setPickerOwnerId('');
              }}
              onSelectEntity={(o) => loadOwnerForEdit(o)}
              items={ownersList}
              getId={(o) => o.id}
              getValue={(o) => o.name}
              getSearchText={(o) =>
                `${o.name} ${o.firstOwnerName || ''} ${o.secondOwnerName || ''} ${o.deedNo || ''} ${o.pan || ''} ${o.phone || ''} ${o.address || ''}`
              }
              renderTitle={(o) =>
                o.secondOwnerName ? `${o.firstOwnerName || o.name} & ${o.secondOwnerName}` : o.name
              }
              renderDetails={(o) =>
                `PAN: ${o.pan || '-'} | Mob: ${o.phone || '-'}${o.deedNo ? ` | Deed: ${o.deedNo}` : ''} | City: ${extractCityFromAddress(o.address)}`
              }
              renderBadge={(o) => (o.bankAccountNo ? 'Bank KYC' : 'Owner')}
              placeholder="Click to browse Lorry Owners or type Name / Deed No / PAN / Mobile..."
              quickPreview={
                pickerOwnerId ? (
                  <EntityQuickPreviewCard
                    kind="owner"
                    party={ownersList.find((x) => x.id === pickerOwnerId)}
                  />
                ) : null
              }
            />
          </div>

          <form
            onSubmit={handleSaveOwner}
            onKeyDown={(e) => {
              if (e.key === 'F2') {
                e.preventDefault();
                setOShowOtherDetails((v) => !v);
              }
            }}
            className="rounded-md border-[5px] border-[#4A80D4] shadow-md overflow-visible bg-[#4A80D4]"
          >
            {/* FoxPro Window Title Bar + Top Sheet Print/PDF Controls */}
            <div className="bg-gradient-to-r from-[#C8DCF7] via-[#DDEAFB] to-[#C8DCF7] text-slate-900 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#4A80D4]">
              <span className="text-xs font-extrabold tracking-wide uppercase">
                OWNER DETAILS ENTRY
                {editingOwnerId ? ` · EDIT: ${oFirstOwner || oName}` : ` (${filteredOwners.length})`}
              </span>
              {renderTopRightSheetButtons('owners')}
            </div>

            {renderKycScanToolbar('Lorry Owner')}

            {blockLocks.owners && (
              <div className="mx-3 my-2 px-3 py-2 rounded bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-700" />
                  Lorry Owner Block Auto-Locked to prevent accidental edits.
                </span>
                <button
                  type="button"
                  onClick={() => setBlockLocks((prev) => ({ ...prev, owners: false }))}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  Unlock to Edit
                </button>
              </div>
            )}

            {/* Photo-Exact Sub-Header Strip: "<Press F2 to Select and other details" | "OWNER DETAILS" */}
            <div className="px-2 pt-1.5 pb-1 bg-[#4A80D4] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setOShowOtherDetails((v) => !v)}
                className="px-2.5 py-0.5 bg-[#1F2428] hover:bg-black text-[#F1F5F9] text-xs font-bold tracking-wide cursor-pointer"
                title="Press F2 or click to show/hide Transport, 2nd Owner, Co-Owners, Deed, TDS %, PIN & Opening Balance details"
              >
                &lt;Press F2 to Select  and other details
              </button>
              <span className="px-2.5 py-0.5 bg-[#67E8F9] text-slate-950 text-xs font-extrabold tracking-wide uppercase">
                OWNER DETAILS
              </span>
            </div>

            {/* Optional F2 Drawer: Preserves all legacy Transport / 2nd Owner / Multi Co-Owners / Deed / TDS / PIN / Opening Balance without altering photo form */}
            {oShowOtherDetails && (
              <div className="mx-2 mb-1.5 p-3 bg-slate-100 border border-slate-300 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Transport / Fleet Name</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Owner Transport Fleet Name"
                    value={oTransportName}
                    onChange={setOTransportName}
                    selectedValues={oMultiSelections.transportName || []}
                    onChangeSelectedValues={(vals) =>
                      setOMultiSelections((prev) => ({ ...prev, transportName: vals }))
                    }
                    options={Array.from(
                      new Set(ownersList.map((o) => o.transportName || '').filter(Boolean))
                    )}
                    storageKey="drc_owner_opt_transport"
                    placeholder="Owner Transport / Fleet Co."
                    disabled={readOnly || blockLocks.owners}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">2nd Owner Name (Optional)</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="2nd Owner Name"
                    value={oSecondOwner}
                    onChange={setOSecondOwner}
                    selectedValues={oMultiSelections.secondOwnerName || []}
                    onChangeSelectedValues={(vals) =>
                      setOMultiSelections((prev) => ({ ...prev, secondOwnerName: vals }))
                    }
                    options={Array.from(
                      new Set(
                        ownersList
                          .flatMap((o) => [o.secondOwnerName || '', o.firstOwnerName || '', o.name || ''])
                          .filter(Boolean)
                      )
                    )}
                    storageKey="drc_owner_opt_second_owner"
                    placeholder="Co-owner / Partner Name"
                    disabled={readOnly || blockLocks.owners}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Deed No (Optional)</label>
                  <input
                    type="text"
                    value={oDeedNo}
                    onChange={(e) => setODeedNo(e.target.value.toUpperCase())}
                    placeholder="Partnership / Sale Deed No"
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Deed Date (Optional)</label>
                  <input
                    type="date"
                    value={oDeedDate}
                    onChange={(e) => setODeedDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Owner TDS %</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="30"
                    value={oTdsPct}
                    onChange={(e) => setOTdsPct(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Opening Balance (₹ Cr)</label>
                  <input
                    type="number"
                    value={oOpening}
                    onChange={(e) => setOOpening(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div className="md:col-span-2">
                  <PinCountryInputs
                    labelPrefix="Owner"
                    pinCode={oPinCode}
                    country={oCountry}
                    onPinChange={setOPinCode}
                    onCountryChange={setOCountry}
                    compact
                  />
                </div>
                <div className="md:col-span-4 space-y-2">
                  <MultiRoleEntitySelector
                    roleLabel="Owner"
                    mode={oMode}
                    onModeChange={setOMode}
                    rows={oAdditionalOwners.map((ao) => ({
                      name: ao.ownerName,
                      pan: ao.pan,
                      mobile: ao.phone,
                      aadhaarNo: ao.aadhaarNo,
                      bankName: ao.bankName,
                      bankAccountNo: ao.bankAccountNo,
                      bankIfsc: ao.bankIfsc,
                      tdsRatePct: ao.tdsRatePct,
                      deedNo: ao.deedNo,
                      deedDate: ao.deedDate,
                    }))}
                    onChangeRows={(nextRows) =>
                      setOAdditionalOwners(
                        nextRows.map((r) => ({
                          ownerName: r.name,
                          deedNo: r.deedNo || '',
                          deedDate: r.deedDate || '',
                          pan: r.pan || '',
                          phone: r.mobile || '',
                          aadhaarNo: r.aadhaarNo || '',
                          bankName: r.bankName || '',
                          bankAccountNo: r.bankAccountNo || '',
                          bankIfsc: r.bankIfsc || '',
                          tdsRatePct: r.tdsRatePct ?? 0,
                        }))
                      )
                    }
                    primarySummary={{
                      name: oFirstOwner || oName,
                      pan: oPan,
                      mobile: oPhone,
                      bankName: oBankName,
                      bankAccountNo: oBankAcc,
                      bankIfsc: oBankIfsc,
                      tdsRatePct: Number(oTdsPct) || 0,
                    }}
                    disabled={readOnly || blockLocks.owners}
                  />
                  {oMode === 'M' && (
                    <div className="rounded border border-blue-200 bg-blue-50/50 p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-extrabold text-[#0D47A1]">
                          Deed / Agreement Holders Sync ({oAdditionalOwners.length} · Unlimited)
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setOAdditionalOwners((prev) => [
                              ...prev,
                              { ownerName: '', deedNo: '', deedDate: '', pan: '', phone: '' },
                            ])
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white text-[11px] font-bold cursor-pointer"
                        >
                          + Add Co-Owner / Deed
                        </button>
                      </div>
                      {oAdditionalOwners.map((ao, idx) => (
                        <div key={idx} className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-center bg-white p-2 border border-slate-200">
                          <input
                            type="text"
                            value={ao.ownerName}
                            onChange={(e) =>
                              setOAdditionalOwners((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, ownerName: e.target.value } : x))
                              )
                            }
                            placeholder={`Co-Owner ${idx + 3} Name`}
                            className="sm:col-span-2 px-2 py-1 border border-slate-300 text-xs"
                          />
                          <input
                            type="text"
                            value={ao.deedNo}
                            onChange={(e) =>
                              setOAdditionalOwners((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, deedNo: e.target.value.toUpperCase() } : x))
                              )
                            }
                            placeholder="Deed No"
                            className="px-2 py-1 border border-slate-300 text-xs font-mono-num uppercase"
                          />
                          <input
                            type="date"
                            value={ao.deedDate}
                            onChange={(e) =>
                              setOAdditionalOwners((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, deedDate: e.target.value } : x))
                              )
                            }
                            className="px-2 py-1 border border-slate-300 text-xs font-mono-num"
                          />
                          <input
                            type="text"
                            value={ao.pan}
                            onChange={(e) =>
                              setOAdditionalOwners((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, pan: e.target.value.toUpperCase() } : x))
                              )
                            }
                            placeholder="PAN No"
                            className="px-2 py-1 border border-slate-300 text-xs font-mono-num uppercase"
                          />
                          <div className="flex gap-1">
                            <input
                              type="text"
                              value={ao.phone}
                              onChange={(e) =>
                                setOAdditionalOwners((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, phone: e.target.value } : x))
                                )
                              }
                              placeholder="Phone"
                              className="flex-1 min-w-0 px-2 py-1 border border-slate-300 text-xs font-mono-num"
                            />
                            <button
                              type="button"
                              onClick={() => setOAdditionalOwners((prev) => prev.filter((_, i) => i !== idx))}
                              className="px-2 py-1 bg-red-50 border border-red-200 text-red-700 text-[11px] font-bold cursor-pointer"
                              title="Remove Co-Owner"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            <fieldset disabled={readOnly || blockLocks.owners} className="contents">
              {/* EXACT PHOTO FORM STRUCTURE: Grey Inner FoxPro Panel with White Border & 13 Exact Rows */}
              <div className="mx-2 mb-2 bg-[#7E8285] border border-white/80 rounded-lg px-4 py-4 sm:px-8 sm:py-5">
                <div className="max-w-3xl mx-auto space-y-2 text-xs">
                  {/* 1. Name */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Name
                    </label>
                    <div className="w-full sm:w-[58%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Owner Name"
                        required
                        value={oFirstOwner || oName}
                        onChange={(val) => {
                          setOFirstOwner(val);
                          setOName(val);
                        }}
                        selectedValues={oMultiSelections.name || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, name: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.flatMap((o) => [o.firstOwnerName || '', o.name || '']),
                              ...vehicles.map((v) => v.ownerName || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_name"
                        searchPlaceholder="Search Owner Name (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 2. PAN No */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      PAN No
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="PAN No"
                        uppercase
                        value={oPan}
                        onChange={(val) => setOPan(val.toUpperCase())}
                        selectedValues={oMultiSelections.pan || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, pan: vals }))
                        }
                        options={Array.from(
                          new Set(ownersList.map((o) => o.pan || '').filter(Boolean))
                        )}
                        storageKey="drc_owner_opt_pan"
                        searchPlaceholder="Search PAN No (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 3. Contact No */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Contact No
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Contact No"
                        value={oPhone}
                        onChange={setOPhone}
                        selectedValues={oMultiSelections.phone || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, phone: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.map((o) => o.phone || ''),
                              ...vehicles.map((v) => v.ownerPhone || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_contact"
                        searchPlaceholder="Search Contact No (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 4. Adhar No: */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Adhar No:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Adhar No:"
                        value={oAadhaar}
                        onChange={setOAadhaar}
                        selectedValues={oMultiSelections.aadhaarNo || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, aadhaarNo: vals }))
                        }
                        options={Array.from(
                          new Set(ownersList.map((o) => o.aadhaarNo || '').filter(Boolean))
                        )}
                        storageKey="drc_owner_opt_aadhaar"
                        searchPlaceholder="Search Adhar No (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 5. Voter ID: */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Voter ID:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Voter ID:"
                        uppercase
                        value={oVoterId}
                        onChange={(val) => setOVoterId(val.toUpperCase())}
                        selectedValues={oMultiSelections.voterId || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, voterId: vals }))
                        }
                        options={Array.from(
                          new Set(
                            ownersList
                              .map((o) => {
                                const ex = (o.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.voterId === 'string' ? ex.voterId : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_voterid"
                        searchPlaceholder="Search Voter ID (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 6. Address (4-line height matching photo) */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Address
                    </label>
                    <div className="w-full sm:w-[92%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Address"
                        multiline
                        rows={4}
                        value={oAddr}
                        onChange={setOAddr}
                        selectedValues={oMultiSelections.address || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, address: vals }))
                        }
                        options={Array.from(
                          new Set(
                            parties.map((p) => p.address || '').filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_address"
                        searchPlaceholder="Search Address / City (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* Spacer before Bank block (matches FoxPro photo spacing) */}
                  <div className="pt-2.5" />

                  {/* 7. Bank Name */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank Name
                    </label>
                    <div className="w-full sm:w-[66%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Name"
                        value={oBankName}
                        onChange={setOBankName}
                        selectedValues={oMultiSelections.bankName || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, bankName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...effectiveBankNames,
                              ...ownersList.map((o) => o.bankName || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_bankname"
                        onAddOption={(v) => addDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        onEditOption={(o, n) => editDropdownItem(ownerUid, effectiveCompany, 'bankNames', o, n)}
                        onDeleteOption={(v) => deleteDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        searchPlaceholder="Search Bank Name (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 8. Bank Address (2-line box matching photo) */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank Address
                    </label>
                    <div className="w-full sm:w-[82%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Address"
                        multiline
                        rows={2}
                        value={oBankAddress}
                        onChange={setOBankAddress}
                        selectedValues={oMultiSelections.bankAddress || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, bankAddress: vals }))
                        }
                        options={Array.from(
                          new Set(
                            ownersList
                              .map((o) => {
                                const ex = (o.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.bankAddress === 'string' ? ex.bankAddress : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_bankaddr"
                        searchPlaceholder="Search Bank Address / Branch (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 9. Bank A/c No. */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank A/c No.
                    </label>
                    <div className="w-full sm:w-[82%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank A/c No."
                        value={oBankAcc}
                        onChange={setOBankAcc}
                        selectedValues={oMultiSelections.bankAccountNo || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, bankAccountNo: vals }))
                        }
                        options={Array.from(
                          new Set(ownersList.map((o) => o.bankAccountNo || '').filter(Boolean))
                        )}
                        storageKey="drc_owner_opt_bankacc"
                        searchPlaceholder="Search Bank A/c No. (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 10. IFSC Code : */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      IFSC Code :
                    </label>
                    <div className="w-full sm:w-[82%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="IFSC Code :"
                        uppercase
                        value={oBankIfsc}
                        onChange={(val) => setOBankIfsc(val.toUpperCase())}
                        selectedValues={oMultiSelections.bankIfsc || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, bankIfsc: vals }))
                        }
                        options={Array.from(
                          new Set(ownersList.map((o) => o.bankIfsc || '').filter(Boolean))
                        )}
                        storageKey="drc_owner_opt_ifsc"
                        searchPlaceholder="Search IFSC Code (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 11. GSTIN */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      GSTIN
                    </label>
                    <div className="w-full sm:w-[44%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="GSTIN"
                        uppercase
                        value={oGstin}
                        onChange={(val) => setOGstin(val.toUpperCase())}
                        selectedValues={oMultiSelections.gstin || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, gstin: vals }))
                        }
                        options={Array.from(
                          new Set(ownersList.map((o) => o.gstin || '').filter(Boolean))
                        )}
                        storageKey="drc_owner_opt_gstin"
                        searchPlaceholder="Search GSTIN (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 12. Edit Name : */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Edit Name :
                    </label>
                    <div className="w-full sm:w-[60%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Edit Name :"
                        value={oEditName}
                        onChange={(val) => setOEditName(val)}
                        selectedValues={oMultiSelections.editName || []}
                        onChangeSelectedValues={(vals) =>
                          setOMultiSelections((prev) => ({ ...prev, editName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            ownersList
                              .flatMap((o) => {
                                const ex = (o.extra_data || {}) as Record<string, unknown>;
                                return [
                                  typeof ex.editName === 'string' ? ex.editName : '',
                                  o.firstOwnerName || '',
                                  o.name || '',
                                ];
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_owner_opt_editname"
                        searchPlaceholder="Search Edit Name (Unlimited)..."
                        disabled={readOnly || blockLocks.owners}
                      />
                    </div>
                  </div>

                  {/* 13. Save (Y/N) */}
                  <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[150px_1fr] items-center gap-2 pt-1">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Save (Y/N)
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="text"
                        aria-label="Save (Y/N)"
                        maxLength={1}
                        value={oSaveYn}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'N') setOSaveYn('N');
                          else if (ch === 'Y' || ch === '') setOSaveYn('Y');
                        }}
                        onKeyDown={(e) => {
                          const k = e.key.toLowerCase();
                          if (k === 'y') {
                            e.preventDefault();
                            setOSaveYn('Y');
                          } else if (k === 'n') {
                            e.preventDefault();
                            setOSaveYn('N');
                          }
                        }}
                        className="w-9 h-[26px] bg-white text-slate-950 text-center font-extrabold text-xs border border-slate-600 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 uppercase"
                      />
                      {editingOwnerId && (
                        <button
                          type="button"
                          onClick={resetOwnerForm}
                          className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-900 border border-slate-500 text-xs font-bold cursor-pointer"
                        >
                          Cancel Edit
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={readOnly || blockLocks.owners}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white border border-white/60 text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {editingOwnerId ? 'Update Owner' : 'Save Owner'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </fieldset>
          </form>

          <div ref={savedListRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredOwners}
              columns={ownerColumns}
              getRowId={(o) => o.id}
              defaultPageSize={50}
              emptyMessage="No lorry owners recorded yet."
            />
          </div>
        </div>
      )}

      {/* BROKERS SHEET (GST + TRADE LICENSE + AADHAAR + PAN + BANK ACCOUNT + TOP-RIGHT PRINT/PDF) */}
      {tab === 'brokers' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-indigo-200 shadow-sm p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-indigo-950 flex items-center gap-1.5">
                <Briefcase className="w-4 h-4 text-indigo-700" />
                Select Broker from Dropdown or Type to Search ({brokersList.length})
              </span>
              {!readOnly && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={resetBrokerForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Clear / Skip
                  </button>
                  <button
                    type="button"
                    onClick={resetBrokerForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add New Broker
                  </button>
                </div>
              )}
            </div>
            <RichEntityPicker<Party>
              ariaLabel="Select Broker or Type to Search"
              value={pickerBrokerText}
              selectedId={pickerBrokerId}
              onChangeText={(txt) => {
                setPickerBrokerText(txt);
                if (!txt) setPickerBrokerId('');
              }}
              onSelectEntity={(b) => loadBrokerForEdit(b)}
              items={brokersList}
              getId={(b) => b.id}
              getValue={(b) => b.name}
              getSearchText={(b) =>
                `${b.name} ${b.pan || ''} ${b.gstin || ''} ${b.phone || ''} ${b.address || ''}`
              }
              renderTitle={(b) => b.name}
              renderDetails={(b) =>
                `PAN: ${b.pan || '-'} | Mob: ${b.phone || '-'} | City: ${extractCityFromAddress(b.address)}`
              }
              renderBadge={(b) => (b.tradeLicenseNo ? 'Licensed' : 'Broker')}
              placeholder="Click to browse Brokers or type Name / PAN / Mobile / City..."
              quickPreview={
                pickerBrokerId ? (
                  <EntityQuickPreviewCard
                    kind="broker"
                    party={brokersList.find((x) => x.id === pickerBrokerId)}
                  />
                ) : null
              }
            />
          </div>

          <form
            onSubmit={handleSaveBroker}
            onKeyDown={(e) => {
              if (e.key === 'F2') {
                e.preventDefault();
                setBShowOtherDetails((v) => !v);
              }
            }}
            className="rounded-md border-[5px] border-[#4A80D4] shadow-md overflow-visible bg-[#4A80D4]"
          >
            {/* FoxPro Window Title Bar + Top Sheet Print/PDF Controls */}
            <div className="bg-gradient-to-r from-[#C8DCF7] via-[#DDEAFB] to-[#C8DCF7] text-slate-900 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#4A80D4]">
              <span className="text-xs font-extrabold tracking-wide uppercase">
                BROKER DETAILS ENTRY
                {editingBrokerId ? ` · EDIT: ${bName}` : ` (${filteredBrokers.length})`}
              </span>
              {renderTopRightSheetButtons('brokers')}
            </div>

            {renderKycScanToolbar('Broker')}

            {blockLocks.brokers && (
              <div className="mx-3 my-2 px-3 py-2 rounded bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-700" />
                  Broker Block Auto-Locked to prevent accidental edits.
                </span>
                <button
                  type="button"
                  onClick={() => setBlockLocks((prev) => ({ ...prev, brokers: false }))}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  Unlock to Edit
                </button>
              </div>
            )}

            {/* Optional F2 Drawer: Preserves Transport/Agency, TDS %, Opening Balance, PIN/Country & Multi Co-Brokers without altering photo form */}
            {bShowOtherDetails && (
              <div className="mx-2 my-1.5 p-3 bg-slate-100 border border-slate-300 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Transport / Agency Name</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Transport / Agency Name"
                    value={bTransportName}
                    onChange={setBTransportName}
                    selectedValues={bMultiSelections.transportName || []}
                    onChangeSelectedValues={(vals) =>
                      setBMultiSelections((prev) => ({ ...prev, transportName: vals }))
                    }
                    options={Array.from(
                      new Set(brokersList.map((b) => b.transportName || '').filter(Boolean))
                    )}
                    storageKey="drc_broker_opt_transport"
                    placeholder="Shree Ganesh Roadways"
                    disabled={readOnly || blockLocks.brokers}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Broker TDS %</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="30"
                    value={bTdsPct}
                    onChange={(e) => setBTdsPct(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Opening Balance (₹ Cr)</label>
                  <input
                    type="number"
                    value={bOpening}
                    onChange={(e) => setBOpening(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div>
                  <PinCountryInputs
                    labelPrefix="Broker"
                    pinCode={bPinCode}
                    country={bCountry}
                    onPinChange={setBPinCode}
                    onCountryChange={setBCountry}
                    compact
                  />
                </div>
                <div className="md:col-span-4">
                  <MultiRoleEntitySelector
                    roleLabel="Broker"
                    mode={bMode}
                    onModeChange={setBMode}
                    rows={bAdditionalBrokers}
                    onChangeRows={setBAdditionalBrokers}
                    primarySummary={{
                      name: bName,
                      pan: bPan,
                      mobile: bPhone,
                      bankName: bBankName,
                      bankAccountNo: bBankAcc,
                      bankIfsc: bBankIfsc,
                      tdsRatePct: Number(bTdsPct) || 0,
                    }}
                    disabled={readOnly || blockLocks.brokers}
                  />
                </div>
              </div>
            )}

            <fieldset disabled={readOnly || blockLocks.brokers} className="contents">
              {/* EXACT PHOTO FORM STRUCTURE: Mauve/Terracotta Rose Inner FoxPro Panel matching image_d9637ea6.png */}
              <div className="mx-2 my-2 bg-[#B87373] border border-white/80 rounded-sm px-4 py-3 sm:px-7 sm:py-4">
                {/* Photo-Exact Sub-Header Strip: "<Press F2 to Select and other details" | "BROKER DETAILS" */}
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setBShowOtherDetails((v) => !v)}
                    className="px-2.5 py-0.5 bg-[#6D2424] hover:bg-[#541A1A] text-[#F1F5F9] text-xs font-bold tracking-wide cursor-pointer"
                    title="Press F2 or click to show/hide Transport/Agency, TDS %, PIN/Country, Opening Balance & Co-Brokers"
                  >
                    &lt;Press F2 to Select  and other details
                  </button>
                  <span className="px-2.5 py-0.5 bg-[#5B93E6] text-slate-950 text-xs font-extrabold italic tracking-wide uppercase">
                    BROKER DETAILS
                  </span>
                </div>

                <div className="max-w-3xl mx-auto space-y-1.5 text-xs">
                  {/* 1. Name of Broker.: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Name of Broker.:
                    </label>
                    <div className="w-full sm:w-[66%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Name of Broker.:"
                        required
                        value={bName}
                        onChange={setBName}
                        selectedValues={bMultiSelections.name || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, name: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.name || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_name"
                        searchPlaceholder="Search Broker Name (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 2. Broker's PAN No.: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Broker&apos;s PAN No.:
                    </label>
                    <div className="w-full sm:w-[38%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Broker's PAN No.:"
                        uppercase
                        value={bPan}
                        onChange={(val) => setBPan(val.toUpperCase())}
                        selectedValues={bMultiSelections.pan || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, pan: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.pan || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_pan"
                        searchPlaceholder="Search PAN No (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 3. Broker's Contact No.: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Broker&apos;s Contact No.:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Broker's Contact No.:"
                        value={bPhone}
                        onChange={setBPhone}
                        selectedValues={bMultiSelections.phone || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, phone: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.phone || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_contact"
                        searchPlaceholder="Search Contact No (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 4. Adhar No: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Adhar No:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Adhar No:"
                        value={bAadhaar}
                        onChange={setBAadhaar}
                        selectedValues={bMultiSelections.aadhaarNo || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, aadhaarNo: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.aadhaarNo || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_aadhaar"
                        searchPlaceholder="Search Adhar No (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 5. Voter ID: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Voter ID:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Voter ID:"
                        uppercase
                        value={bVoterId}
                        onChange={(val) => setBVoterId(val.toUpperCase())}
                        selectedValues={bMultiSelections.voterId || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, voterId: vals }))
                        }
                        options={Array.from(
                          new Set(
                            brokersList
                              .map((b) => {
                                const ex = (b.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.voterId === 'string' ? ex.voterId : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_broker_opt_voterid"
                        searchPlaceholder="Search Voter ID (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 6. Broker's Address. : (4-line stacked white box matching photo) */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Broker&apos;s Address. :
                    </label>
                    <div className="w-full sm:w-[92%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Broker's Address. :"
                        multiline
                        rows={4}
                        value={bAddr}
                        onChange={setBAddr}
                        selectedValues={bMultiSelections.address || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, address: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.address || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_address"
                        searchPlaceholder="Search Address / City (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* Spacer matching photo */}
                  <div className="pt-1.5" />

                  {/* 7. GST NO : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      GST NO :
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="GST NO :"
                        uppercase
                        value={bGstin}
                        onChange={(val) => setBGstin(val.toUpperCase())}
                        selectedValues={bMultiSelections.gstin || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, gstin: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.gstin || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_gstin"
                        searchPlaceholder="Search GST NO (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 8. Trade License : (wide field matching photo) */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Trade License :
                    </label>
                    <div className="w-full sm:w-[92%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Trade License :"
                        uppercase
                        value={bTradeLicense}
                        onChange={(val) => setBTradeLicense(val.toUpperCase())}
                        selectedValues={bMultiSelections.tradeLicenseNo || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, tradeLicenseNo: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.tradeLicenseNo || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_tradelicense"
                        searchPlaceholder="Search Trade License (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 9. Contact Person: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Contact Person:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Contact Person:"
                        value={bContactPerson}
                        onChange={setBContactPerson}
                        selectedValues={bMultiSelections.contactPerson || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, contactPerson: vals }))
                        }
                        options={Array.from(
                          new Set(
                            brokersList
                              .map((b) => {
                                const ex = (b.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.contactPerson === 'string' ? ex.contactPerson : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_broker_opt_contactperson"
                        searchPlaceholder="Search Contact Person (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 10. Bank Name */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Bank Name
                    </label>
                    <div className="w-full sm:w-[66%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Name"
                        value={bBankName}
                        onChange={setBBankName}
                        selectedValues={bMultiSelections.bankName || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, bankName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...effectiveBankNames,
                              ...brokersList.map((b) => b.bankName || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_broker_opt_bankname"
                        onAddOption={(v) => addDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        onEditOption={(o, n) => editDropdownItem(ownerUid, effectiveCompany, 'bankNames', o, n)}
                        onDeleteOption={(v) => deleteDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        searchPlaceholder="Search Bank Name (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 11. Bank Address (2-line stacked white box matching photo) */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Bank Address
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Address"
                        multiline
                        rows={2}
                        value={bBankAddress}
                        onChange={setBBankAddress}
                        selectedValues={bMultiSelections.bankAddress || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, bankAddress: vals }))
                        }
                        options={Array.from(
                          new Set(
                            brokersList
                              .map((b) => {
                                const ex = (b.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.bankAddress === 'string' ? ex.bankAddress : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_broker_opt_bankaddr"
                        searchPlaceholder="Search Bank Address / Branch (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 12. Bank A/c No. */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Bank A/c No.
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank A/c No."
                        value={bBankAcc}
                        onChange={setBBankAcc}
                        selectedValues={bMultiSelections.bankAccountNo || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, bankAccountNo: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.bankAccountNo || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_bankacc"
                        searchPlaceholder="Search Bank A/c No. (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 13. IFSC Code : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      IFSC Code :
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="IFSC Code :"
                        uppercase
                        value={bBankIfsc}
                        onChange={(val) => setBBankIfsc(val.toUpperCase())}
                        selectedValues={bMultiSelections.bankIfsc || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, bankIfsc: vals }))
                        }
                        options={Array.from(
                          new Set(brokersList.map((b) => b.bankIfsc || '').filter(Boolean))
                        )}
                        storageKey="drc_broker_opt_ifsc"
                        searchPlaceholder="Search IFSC Code (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 14. Edit Name : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2 pt-1">
                    <label className="text-right font-extrabold text-white bg-[#3D67BA] px-1.5 leading-[26px]">
                      Edit Name :
                    </label>
                    <div className="w-full sm:w-[58%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Edit Name :"
                        value={bEditName}
                        onChange={setBEditName}
                        selectedValues={bMultiSelections.editName || []}
                        onChangeSelectedValues={(vals) =>
                          setBMultiSelections((prev) => ({ ...prev, editName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            brokersList
                              .flatMap((b) => {
                                const ex = (b.extra_data || {}) as Record<string, unknown>;
                                return [
                                  typeof ex.editName === 'string' ? ex.editName : '',
                                  b.name || '',
                                ];
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_broker_opt_editname"
                        searchPlaceholder="Search Edit Name (Unlimited)..."
                        disabled={readOnly || blockLocks.brokers}
                      />
                    </div>
                  </div>

                  {/* 15. Save (Y/N) : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-center gap-2 pt-1">
                    <label className="text-right font-extrabold text-white bg-[#2E1E22]/75 px-1.5 leading-[26px]">
                      Save (Y/N) :
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="text"
                        aria-label="Save (Y/N) :"
                        maxLength={1}
                        value={bSaveYn}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'N') setBSaveYn('N');
                          else if (ch === 'Y' || ch === '') setBSaveYn('Y');
                        }}
                        onKeyDown={(e) => {
                          const k = e.key.toLowerCase();
                          if (k === 'y') {
                            e.preventDefault();
                            setBSaveYn('Y');
                          } else if (k === 'n') {
                            e.preventDefault();
                            setBSaveYn('N');
                          }
                        }}
                        className="w-9 h-[26px] bg-white text-slate-950 text-center font-extrabold text-xs border border-slate-600 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 uppercase"
                      />
                      {editingBrokerId && (
                        <button
                          type="button"
                          onClick={resetBrokerForm}
                          className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-900 border border-slate-500 text-xs font-bold cursor-pointer"
                        >
                          Cancel Edit
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={readOnly || blockLocks.brokers}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white border border-white/60 text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {editingBrokerId ? 'Update Broker' : 'Save Broker'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </fieldset>
          </form>

          <div ref={savedListRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredBrokers}
              columns={brokerColumns}
              getRowId={(b) => b.id}
              defaultPageSize={50}
              emptyMessage="No brokers added yet."
            />
          </div>
        </div>
      )}

      {/* LORRY REGISTER (VEHICLES) WITH TOP-RIGHT PRINT PREVIEW / PRINT OUT / DOWNLOAD PDF */}
      {tab === 'vehicles' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-blue-200 shadow-sm p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-blue-950 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-blue-700" />
                Select Lorry from Dropdown or Type to Search ({vehicles.length})
              </span>
              {!readOnly && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={resetVehicleForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Clear / Skip
                  </button>
                  <button
                    type="button"
                    onClick={resetVehicleForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add New Lorry
                  </button>
                </div>
              )}
            </div>
            <RichEntityPicker<Vehicle>
              ariaLabel="Select Vehicle or Type to Search"
              value={pickerVehicleText}
              selectedId={pickerVehicleId}
              onChangeText={(txt) => {
                setPickerVehicleText(txt);
                if (!txt) setPickerVehicleId('');
              }}
              onSelectEntity={(v) => loadVehicleForEdit(v)}
              items={vehicles}
              getId={(v) => v.id}
              getValue={(v) => v.truckNo}
              getSearchText={(v) =>
                `${v.truckNo} ${v.ownerName} ${v.vehicleType || ''} ${v.vehicleMake || ''} ${v.ownerPhone || ''}`
              }
              renderTitle={(v) => v.truckNo}
              renderDetails={(v) => formatVehicleDetailsLine(v)}
              renderBadge={(v) => v.vehicleMake || v.vehicleType || 'Lorry'}
              placeholder="Click to browse Lorry Register or type Truck No. / Owner Name / Type..."
              quickPreview={
                pickerVehicleId ? (
                  <EntityQuickPreviewCard
                    kind="vehicle"
                    vehicle={vehicles.find((x) => x.id === pickerVehicleId)}
                  />
                ) : null
              }
            />
          </div>

          <form
            onSubmit={handleSaveVehicle}
            onKeyDown={(e) => {
              if (e.key === 'F2') {
                e.preventDefault();
                setVShowOtherDetails((v) => !v);
              }
            }}
            className="rounded-md border-[5px] border-[#4A80D4] shadow-md overflow-visible bg-[#4A80D4]"
          >
            {/* FoxPro Window Title Bar + Top Sheet Print/PDF Controls */}
            <div className="bg-gradient-to-r from-[#C8DCF7] via-[#DDEAFB] to-[#C8DCF7] text-slate-900 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#4A80D4]">
              <span className="text-xs font-extrabold tracking-wide uppercase">
                VEHICLE DETAILS ENTRY
                {editingVehicleId ? ` · EDIT: ${vTruck}` : ` (${filteredVehicles.length})`}
              </span>
              {renderTopRightSheetButtons('vehicles')}
            </div>

            {renderKycScanToolbar('Vehicle')}

            {blockLocks.vehicles && (
              <div className="mx-3 my-2 px-3 py-2 rounded bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-700" />
                  Lorry Register Block Auto-Locked to prevent accidental edits.
                </span>
                <button
                  type="button"
                  onClick={() => setBlockLocks((prev) => ({ ...prev, vehicles: false }))}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  Unlock to Edit
                </button>
              </div>
            )}

            {/* Photo-Exact Sub-Header Strip: "<Press F2 to Select and other details" | "VEHICLE DETAILS" */}
            <div className="px-2 pt-1.5 pb-1 bg-[#5B98E2] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setVShowOtherDetails((v) => !v)}
                className="px-2.5 py-0.5 bg-[#7B2828] hover:bg-[#5E1C1C] text-[#F1F5F9] text-xs font-bold tracking-wide cursor-pointer"
                title="Press F2 or click to show/hide Capacity / Remarks, RC Expiry & National Permit Expiry"
              >
                &lt;Press F2 to Select  and other details
              </button>
              <span className="px-2.5 py-0.5 bg-[#67E8F9] text-slate-950 text-xs font-extrabold italic tracking-wide uppercase">
                VEHICLE DETAILS
              </span>
              <span className="w-16 hidden sm:inline-block" />
            </div>

            {/* Optional F2 Drawer: Preserves Capacity / Remarks, RC Expiry & National Permit Expiry */}
            {vShowOtherDetails && (
              <div className="mx-2 mb-1.5 p-3 bg-slate-100 border border-slate-300 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Capacity / Remarks Type</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Capacity / Remarks Type"
                    value={vType}
                    onChange={setVType}
                    selectedValues={vMultiSelections.vehicleType || []}
                    onChangeSelectedValues={(vals) =>
                      setVMultiSelections((prev) => ({ ...prev, vehicleType: vals }))
                    }
                    options={Array.from(
                      new Set(
                        [
                          '22 FT Open Trailer',
                          ...effectiveVehicleBodyTypes,
                          ...vehicles.map((v) => v.vehicleType || ''),
                        ].filter(Boolean)
                      )
                    )}
                    storageKey="drc_vehicle_opt_capacity"
                    placeholder="22 FT Open Trailer / 12 Wheeler..."
                    disabled={readOnly || blockLocks.vehicles}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">RC Expiry</label>
                  <input
                    type="date"
                    value={vRc}
                    onChange={(e) => setVRc(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">National Permit Expiry</label>
                  <input
                    type="date"
                    value={vNatPermit}
                    onChange={(e) => setVNatPermit(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
              </div>
            )}

            <fieldset disabled={readOnly || blockLocks.vehicles} className="contents">
              {/* EXACT PHOTO 3-BAND FOXPRO VEHICLE FORM STRUCTURE matching image_b16fae87.png */}
              <div className="bg-[#5B98E2] px-2 pb-2 space-y-2 text-xs">
                {/* BAND 1: VEHICLE PARTICULARS (Mauve/Rose Rounded Panel) */}
                <div className="bg-[#B98B8B] border border-slate-700/40 rounded-xl px-3 py-2.5 sm:px-5 space-y-2">
                  <div className="flex justify-center">
                    <div className="bg-[#6E2626] text-white font-extrabold text-[11px] tracking-wider uppercase px-4 py-0.5 rounded-sm">
                      &lt;—————— VEHICLE PARTICULARS ——————&gt;
                    </div>
                  </div>

                  {/* Row 1: Vehicle No..: | Make : | Type : | Colour: */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-start">
                    <div className="md:col-span-3 grid grid-cols-[100px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Vehicle No..:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Vehicle No..:"
                        required
                        uppercase
                        value={vTruck}
                        onChange={(val) => setVTruck(val.toUpperCase())}
                        selectedValues={vMultiSelections.truckNo || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, truckNo: vals }))
                        }
                        options={Array.from(
                          new Set(vehicles.map((v) => v.truckNo || '').filter(Boolean))
                        )}
                        storageKey="drc_vehicle_opt_truckno"
                        searchPlaceholder="Search Vehicle No (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-4 grid grid-cols-[65px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Make :
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Make :"
                        value={vMake}
                        onChange={setVMake}
                        selectedValues={vMultiSelections.vehicleMake || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, vehicleMake: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...VEHICLE_MAKE_OPTIONS,
                              ...vehicles.map((v) => v.vehicleMake || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_make"
                        searchPlaceholder="Search Make (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-3 grid grid-cols-[55px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Type :
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Type :"
                        value={vBodyType}
                        onChange={(val) => {
                          setVBodyType(val);
                          if (val) setVType(val);
                        }}
                        selectedValues={vMultiSelections.bodyType || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, bodyType: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...effectiveVehicleBodyTypes,
                              ...vehicles.map((v) => v.bodyType || v.vehicleType || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_type"
                        onAddOption={(v) => addDropdownItem(ownerUid, effectiveCompany, 'vehicleBodyTypes', v)}
                        onEditOption={(o, n) => editDropdownItem(ownerUid, effectiveCompany, 'vehicleBodyTypes', o, n)}
                        onDeleteOption={(v) => deleteDropdownItem(ownerUid, effectiveCompany, 'vehicleBodyTypes', v)}
                        searchPlaceholder="Search Type (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-2 grid grid-cols-[60px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Colour:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Colour:"
                        value={vColor}
                        onChange={setVColor}
                        selectedValues={vMultiSelections.vehicleColor || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, vehicleColor: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...VEHICLE_COLOR_OPTIONS,
                              ...vehicles.map((v) => v.vehicleColor || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_colour"
                        searchPlaceholder="Search Colour..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>
                  </div>

                  {/* Row 2: Engine No..: | Chassis No.: | (S)elf / (M)arket.: | TDS Declaration (Y/N) .: | Regn. Date : */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-start">
                    <div className="md:col-span-3 grid grid-cols-[100px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Engine No..:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Engine No..:"
                        uppercase
                        value={vEngine}
                        onChange={(val) => setVEngine(val.toUpperCase())}
                        selectedValues={vMultiSelections.engineNo || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, engineNo: vals }))
                        }
                        options={Array.from(
                          new Set(vehicles.map((v) => v.engineNo || '').filter(Boolean))
                        )}
                        storageKey="drc_vehicle_opt_engine"
                        searchPlaceholder="Search Engine No (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-3 grid grid-cols-[90px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Chassis No.:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Chassis No.:"
                        uppercase
                        value={vChassis}
                        onChange={(val) => setVChassis(val.toUpperCase())}
                        selectedValues={vMultiSelections.chassisNo || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, chassisNo: vals }))
                        }
                        options={Array.from(
                          new Set(vehicles.map((v) => v.chassisNo || '').filter(Boolean))
                        )}
                        storageKey="drc_vehicle_opt_chassis"
                        searchPlaceholder="Search Chassis No (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-2 flex items-center gap-1">
                      <label className="font-extrabold text-white bg-[#6E2626] px-1 leading-[26px] whitespace-nowrap">
                        (S)elf / (M)arket.:
                      </label>
                      <input
                        type="text"
                        aria-label="(S)elf / (M)arket.:"
                        maxLength={1}
                        value={vSelfOrMarket}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'S' || ch === 'M' || ch === '') setVSelfOrMarket(ch);
                        }}
                        className="w-8 h-[26px] bg-white text-slate-950 text-center font-extrabold border border-slate-600 rounded-none uppercase"
                      />
                    </div>

                    <div className="md:col-span-2 flex items-center gap-1">
                      <label className="font-extrabold text-white bg-[#6E2626] px-1 leading-[26px] whitespace-nowrap">
                        TDS Declaration (Y/N) .:
                      </label>
                      <input
                        type="text"
                        aria-label="TDS Declaration (Y/N) .:"
                        maxLength={1}
                        value={vTdsDeclaration}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'Y' || ch === 'N' || ch === '') setVTdsDeclaration(ch);
                        }}
                        className="w-8 h-[26px] bg-white text-slate-950 text-center font-extrabold border border-slate-600 rounded-none uppercase"
                      />
                    </div>

                    <div className="md:col-span-2 grid grid-cols-[75px_1fr] items-center gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px] whitespace-nowrap">
                        Regn. Date :
                      </label>
                      <input
                        type="date"
                        aria-label="Registration Date"
                        value={vRegDate}
                        onChange={(e) => setVRegDate(e.target.value)}
                        className="w-full h-[26px] px-1.5 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                      />
                    </div>
                  </div>
                </div>

                {/* BAND 2: ROAD TAX / INSURANCE / PERMIT / FITNESS / POLLUTION (Cream Rounded Panel) */}
                <div className="bg-[#E7E5D0] border border-slate-700/40 rounded-xl px-3 py-2.5 sm:px-5">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                    {/* COLUMN 1: ROAD TAX + INSURANCE */}
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <div className="flex justify-center">
                          <span className="px-3 py-0.5 bg-[#2B253A] text-white font-extrabold uppercase tracking-wider text-[11px]">
                            ROAD TAX
                          </span>
                        </div>
                        <div className="grid grid-cols-[125px_1fr] items-start gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Road Tax Token No
                          </label>
                          <UnlimitedSearchMultiSelect
                            ariaLabel="Road Tax Token No"
                            uppercase
                            value={vRoadTaxNo}
                            onChange={(val) => setVRoadTaxNo(val.toUpperCase())}
                            selectedValues={vMultiSelections.roadTaxTokenNo || []}
                            onChangeSelectedValues={(vals) =>
                              setVMultiSelections((prev) => ({ ...prev, roadTaxTokenNo: vals }))
                            }
                            options={Array.from(
                              new Set(
                                vehicles
                                  .map((v) => {
                                    const ex = (v.extra_data || {}) as Record<string, unknown>;
                                    return typeof ex.roadTaxTokenNo === 'string' ? ex.roadTaxTokenNo : '';
                                  })
                                  .filter(Boolean)
                              )
                            )}
                            storageKey="drc_vehicle_opt_roadtaxno"
                            searchPlaceholder="Search Token No (Unlimited)..."
                            disabled={readOnly || blockLocks.vehicles}
                          />
                        </div>
                        <div className="grid grid-cols-[125px_1fr] items-center gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Road Tax valid Till
                          </label>
                          <input
                            type="date"
                            aria-label="Road Tax valid Till"
                            value={vRoadTax}
                            onChange={(e) => setVRoadTax(e.target.value)}
                            className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-center">
                          <span className="px-3 py-0.5 bg-[#2B253A] text-white font-extrabold uppercase tracking-wider text-[11px]">
                            INSURANCE
                          </span>
                        </div>
                        <div className="grid grid-cols-[125px_1fr] items-start gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Insurance Company
                          </label>
                          <UnlimitedSearchMultiSelect
                            ariaLabel="Insurance Company"
                            value={vInsCompany}
                            onChange={setVInsCompany}
                            selectedValues={vMultiSelections.insuranceCompany || []}
                            onChangeSelectedValues={(vals) =>
                              setVMultiSelections((prev) => ({ ...prev, insuranceCompany: vals }))
                            }
                            options={Array.from(
                              new Set(
                                vehicles
                                  .map((v) => {
                                    const ex = (v.extra_data || {}) as Record<string, unknown>;
                                    return typeof ex.insuranceCompany === 'string' ? ex.insuranceCompany : '';
                                  })
                                  .filter(Boolean)
                              )
                            )}
                            storageKey="drc_vehicle_opt_insco"
                            searchPlaceholder="Search Insurance Co (Unlimited)..."
                            disabled={readOnly || blockLocks.vehicles}
                          />
                        </div>
                        <div className="grid grid-cols-[125px_1fr] items-start gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Certificate No
                          </label>
                          <UnlimitedSearchMultiSelect
                            ariaLabel="Insurance Certificate No"
                            uppercase
                            value={vInsCertNo}
                            onChange={(val) => setVInsCertNo(val.toUpperCase())}
                            selectedValues={vMultiSelections.insuranceCertNo || []}
                            onChangeSelectedValues={(vals) =>
                              setVMultiSelections((prev) => ({ ...prev, insuranceCertNo: vals }))
                            }
                            options={Array.from(
                              new Set(
                                vehicles
                                  .map((v) => {
                                    const ex = (v.extra_data || {}) as Record<string, unknown>;
                                    return typeof ex.insuranceCertNo === 'string' ? ex.insuranceCertNo : '';
                                  })
                                  .filter(Boolean)
                              )
                            )}
                            storageKey="drc_vehicle_opt_inscert"
                            searchPlaceholder="Search Certificate No (Unlimited)..."
                            disabled={readOnly || blockLocks.vehicles}
                          />
                        </div>
                        <div className="grid grid-cols-[125px_1fr] items-center gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Valid Till
                          </label>
                          <input
                            type="date"
                            aria-label="Insurance Valid Till"
                            value={vIns}
                            onChange={(e) => setVIns(e.target.value)}
                            className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                          />
                        </div>
                      </div>
                    </div>

                    {/* COLUMN 2: PERMIT + FITNESS */}
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <div className="flex justify-center">
                          <span className="px-3 py-0.5 bg-[#2B253A] text-white font-extrabold uppercase tracking-wider text-[11px]">
                            PERMIT
                          </span>
                        </div>
                        <div className="grid grid-cols-[105px_1fr] items-start gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Permit No
                          </label>
                          <UnlimitedSearchMultiSelect
                            ariaLabel="Permit No"
                            uppercase
                            value={vPermitNo}
                            onChange={(val) => setVPermitNo(val.toUpperCase())}
                            selectedValues={vMultiSelections.permitNo || []}
                            onChangeSelectedValues={(vals) =>
                              setVMultiSelections((prev) => ({ ...prev, permitNo: vals }))
                            }
                            options={Array.from(
                              new Set(
                                vehicles
                                  .map((v) => {
                                    const ex = (v.extra_data || {}) as Record<string, unknown>;
                                    return typeof ex.permitNo === 'string' ? ex.permitNo : '';
                                  })
                                  .filter(Boolean)
                              )
                            )}
                            storageKey="drc_vehicle_opt_permitno"
                            searchPlaceholder="Search Permit No (Unlimited)..."
                            disabled={readOnly || blockLocks.vehicles}
                          />
                        </div>
                        <div className="grid grid-cols-[105px_1fr] items-center gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Valid From
                          </label>
                          <input
                            type="date"
                            aria-label="Permit Valid From"
                            value={vPermitValidFrom}
                            onChange={(e) => setVPermitValidFrom(e.target.value)}
                            className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                          />
                        </div>
                        <div className="grid grid-cols-[105px_1fr] items-center gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            To
                          </label>
                          <input
                            type="date"
                            aria-label="Permit Valid To"
                            value={vPermit}
                            onChange={(e) => setVPermit(e.target.value)}
                            className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-center">
                          <span className="px-3 py-0.5 bg-[#2B253A] text-white font-extrabold uppercase tracking-wider text-[11px]">
                            FITNESS
                          </span>
                        </div>
                        <div className="grid grid-cols-[105px_1fr] items-start gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Certificate No
                          </label>
                          <UnlimitedSearchMultiSelect
                            ariaLabel="Fitness Certificate No"
                            uppercase
                            value={vFitCertNo}
                            onChange={(val) => setVFitCertNo(val.toUpperCase())}
                            selectedValues={vMultiSelections.fitnessCertNo || []}
                            onChangeSelectedValues={(vals) =>
                              setVMultiSelections((prev) => ({ ...prev, fitnessCertNo: vals }))
                            }
                            options={Array.from(
                              new Set(
                                vehicles
                                  .map((v) => {
                                    const ex = (v.extra_data || {}) as Record<string, unknown>;
                                    return typeof ex.fitnessCertNo === 'string' ? ex.fitnessCertNo : '';
                                  })
                                  .filter(Boolean)
                              )
                            )}
                            storageKey="drc_vehicle_opt_fitcert"
                            searchPlaceholder="Search Fitness Cert No (Unlimited)..."
                            disabled={readOnly || blockLocks.vehicles}
                          />
                        </div>
                        <div className="grid grid-cols-[105px_1fr] items-center gap-1">
                          <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                            Valid Till
                          </label>
                          <input
                            type="date"
                            aria-label="Fitness Valid Till"
                            value={vFit}
                            onChange={(e) => setVFit(e.target.value)}
                            className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                          />
                        </div>
                      </div>
                    </div>

                    {/* COLUMN 3: POLLUTION */}
                    <div className="space-y-1">
                      <div className="flex justify-center">
                        <span className="px-3 py-0.5 bg-[#2B253A] text-white font-extrabold uppercase tracking-wider text-[11px]">
                          POLLUTION
                        </span>
                      </div>
                      <div className="grid grid-cols-[105px_1fr] items-start gap-1">
                        <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                          Certificate No
                        </label>
                        <UnlimitedSearchMultiSelect
                          ariaLabel="Pollution Certificate No"
                          uppercase
                          value={vPucCertNo}
                          onChange={(val) => setVPucCertNo(val.toUpperCase())}
                          selectedValues={vMultiSelections.pollutionCertNo || []}
                          onChangeSelectedValues={(vals) =>
                            setVMultiSelections((prev) => ({ ...prev, pollutionCertNo: vals }))
                          }
                          options={Array.from(
                            new Set(
                              vehicles
                                .map((v) => {
                                  const ex = (v.extra_data || {}) as Record<string, unknown>;
                                  return typeof ex.pollutionCertNo === 'string' ? ex.pollutionCertNo : '';
                                })
                                .filter(Boolean)
                            )
                          )}
                          storageKey="drc_vehicle_opt_puccert"
                          searchPlaceholder="Search PUC Cert No (Unlimited)..."
                          disabled={readOnly || blockLocks.vehicles}
                        />
                      </div>
                      <div className="grid grid-cols-[105px_1fr] items-center gap-1">
                        <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                          Valid Till
                        </label>
                        <input
                          type="date"
                          aria-label="Pollution Valid Till"
                          value={vPuc}
                          onChange={(e) => setVPuc(e.target.value)}
                          className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* BAND 3: OWNERS'S DETAILS (Olive/Mustard-Brown Rounded Panel) */}
                <div className="bg-[#8C7B26] border border-slate-700/40 rounded-xl px-3 py-2.5 sm:px-5 space-y-2">
                  <div className="flex justify-center">
                    <div className="bg-[#6E2626] text-white font-extrabold text-[11px] tracking-wider uppercase px-4 py-0.5 rounded-sm">
                      &lt;—————— OWNERS&apos;S DETAILS ——————&gt;
                    </div>
                  </div>

                  {/* Owner's Name.: | Owner's Ph. Nos.: | PAN No.: */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-start">
                    <div className="md:col-span-4 grid grid-cols-[110px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Owner&apos;s Name.:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Owner's Name.:"
                        required
                        value={vOwner}
                        onChange={(nextOwner) => {
                          setVOwner(nextOwner);
                          const matchedOwner = ownersList.find(
                            (o) =>
                              (o.firstOwnerName || o.name).trim().toLowerCase() ===
                              nextOwner.trim().toLowerCase()
                          );
                          if (matchedOwner) {
                            if (!vPhone.trim() && matchedOwner.phone) setVPhone(matchedOwner.phone);
                            if (!vOwnerPan.trim() && matchedOwner.pan) setVOwnerPan(matchedOwner.pan);
                            if (!vOwnerAddr.trim() && matchedOwner.address) setVOwnerAddr(matchedOwner.address);
                          }
                        }}
                        selectedValues={vMultiSelections.ownerName || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, ownerName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.map((o) => o.firstOwnerName || o.name || ''),
                              ...vehicles.map((v) => v.ownerName || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_ownername"
                        searchPlaceholder="Search Owner Name (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-4 grid grid-cols-[120px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        Owner&apos;s Ph. Nos.:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Owner's Ph. Nos.:"
                        value={vPhone}
                        onChange={setVPhone}
                        selectedValues={vMultiSelections.ownerPhone || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, ownerPhone: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.map((o) => o.phone || ''),
                              ...vehicles.map((v) => v.ownerPhone || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_ownerphone"
                        searchPlaceholder="Search Owner Phone (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>

                    <div className="md:col-span-4 grid grid-cols-[75px_1fr] items-start gap-1">
                      <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                        PAN No.:
                      </label>
                      <UnlimitedSearchMultiSelect
                        ariaLabel="PAN No.:"
                        uppercase
                        value={vOwnerPan}
                        onChange={(val) => setVOwnerPan(val.toUpperCase())}
                        selectedValues={vMultiSelections.ownerPan || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, ownerPan: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.map((o) => o.pan || ''),
                              ...vehicles.map((v) => {
                                const ex = (v.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.ownerPan === 'string' ? ex.ownerPan : '';
                              }),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_ownerpan"
                        searchPlaceholder="Search PAN No (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>
                  </div>

                  {/* Owner's Address.: */}
                  <div className="grid grid-cols-[120px_1fr] items-start gap-1">
                    <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                      Owner&apos;s Address.:
                    </label>
                    <div className="w-full sm:w-[75%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Owner's Address.:"
                        value={vOwnerAddr}
                        onChange={setVOwnerAddr}
                        selectedValues={vMultiSelections.ownerAddress || []}
                        onChangeSelectedValues={(vals) =>
                          setVMultiSelections((prev) => ({ ...prev, ownerAddress: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...ownersList.map((o) => o.address || ''),
                              ...vehicles.map((v) => {
                                const ex = (v.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.ownerAddress === 'string' ? ex.ownerAddress : '';
                              }),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_vehicle_opt_owneraddr"
                        searchPlaceholder="Search Owner Address (Unlimited)..."
                        disabled={readOnly || blockLocks.vehicles}
                      />
                    </div>
                  </div>

                  {/* Save (Y/N) : */}
                  <div className="grid grid-cols-[120px_1fr] items-center gap-2 pt-1">
                    <label className="text-right font-extrabold text-white bg-[#6E2626] px-1 leading-[26px]">
                      Save (Y/N) :
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="text"
                        aria-label="Save (Y/N) :"
                        maxLength={1}
                        value={vSaveYn}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'N') setVSaveYn('N');
                          else if (ch === 'Y' || ch === '') setVSaveYn('Y');
                        }}
                        onKeyDown={(e) => {
                          const k = e.key.toLowerCase();
                          if (k === 'y') {
                            e.preventDefault();
                            setVSaveYn('Y');
                          } else if (k === 'n') {
                            e.preventDefault();
                            setVSaveYn('N');
                          }
                        }}
                        className="w-9 h-[26px] bg-white text-slate-950 text-center font-extrabold text-xs border border-slate-600 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 uppercase"
                      />
                      {editingVehicleId && (
                        <button
                          type="button"
                          onClick={resetVehicleForm}
                          className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-900 border border-slate-500 text-xs font-bold cursor-pointer"
                        >
                          Cancel Edit
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={readOnly || blockLocks.vehicles}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white border border-white/60 text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {editingVehicleId ? 'Update Vehicle' : 'Save Vehicle'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </fieldset>
          </form>

          <div ref={savedListRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredVehicles}
              columns={vehicleColumns}
              getRowId={(v) => v.id}
              defaultPageSize={50}
              emptyMessage="No vehicles matching search."
            />
          </div>
        </div>
      )}

      {/* DRIVERS SHEET WITH TOP-RIGHT PRINT PREVIEW / PRINT OUT / DOWNLOAD PDF */}
      {tab === 'drivers' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-teal-200 shadow-sm p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-teal-950 flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-teal-700" />
                Select Driver from Dropdown or Type to Search ({drivers.length})
              </span>
              {!readOnly && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={resetDriverForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Clear / Skip
                  </button>
                  <button
                    type="button"
                    onClick={resetDriverForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add New Driver
                  </button>
                </div>
              )}
            </div>
            <RichEntityPicker<Driver>
              ariaLabel="Select Driver or Type to Search"
              value={pickerDriverText}
              selectedId={pickerDriverId}
              onChangeText={(txt) => {
                setPickerDriverText(txt);
                if (!txt) setPickerDriverId('');
              }}
              onSelectEntity={(d) => loadDriverForEdit(d)}
              items={drivers}
              getId={(d) => d.id}
              getValue={(d) => d.name}
              getSearchText={(d) =>
                `${d.name} ${d.dlNo} ${d.phone || ''} ${d.address || ''} ${d.panNo || ''}`
              }
              renderTitle={(d) => d.name}
              renderDetails={(d) => formatDriverDetailsLine(d)}
              renderBadge={(d) => (d.dlExpiry ? `Exp ${d.dlExpiry}` : 'Driver')}
              placeholder="Click to browse Drivers & KYC or type Driver Name / D/L No. / Mobile..."
              quickPreview={
                pickerDriverId ? (
                  <EntityQuickPreviewCard
                    kind="driver"
                    driver={drivers.find((x) => x.id === pickerDriverId)}
                  />
                ) : null
              }
            />
          </div>

          <form
            onSubmit={handleSaveDriver}
            onKeyDown={(e) => {
              if (e.key === 'F2') {
                e.preventDefault();
                setDShowOtherDetails((v) => !v);
              }
            }}
            className="rounded-md border-[5px] border-[#4A80D4] shadow-md overflow-visible bg-[#4A80D4]"
          >
            {/* FoxPro Window Title Bar + Top Sheet Print/PDF Controls */}
            <div className="bg-gradient-to-r from-[#C8DCF7] via-[#DDEAFB] to-[#C8DCF7] text-slate-900 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#4A80D4]">
              <span className="text-xs font-extrabold tracking-wide uppercase">
                DRIVERS DETAILS ENTRY
                {editingDriverId ? ` · EDIT: ${dName}` : ` (${filteredDrivers.length})`}
              </span>
              {renderTopRightSheetButtons('drivers')}
            </div>

            {renderKycScanToolbar('Driver')}

            {blockLocks.drivers && (
              <div className="mx-3 my-2 px-3 py-2 rounded bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-700" />
                  Driver Block Auto-Locked to prevent accidental edits.
                </span>
                <button
                  type="button"
                  onClick={() => setBlockLocks((prev) => ({ ...prev, drivers: false }))}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  Unlock to Edit
                </button>
              </div>
            )}

            {/* Photo-Exact Sub-Header Strip: "<Press F2 to Select and other details" | "DRIVER DETAILS" */}
            <div className="px-2 pt-1.5 pb-1 bg-[#4A80D4] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setDShowOtherDetails((v) => !v)}
                className="px-2.5 py-0.5 bg-[#2F6F6D] hover:bg-[#235755] text-[#F1F5F9] text-xs font-bold tracking-wide cursor-pointer"
                title="Press F2 or click to show/hide Father Name, Driver TDS %, PIN/Country & Multi Co-Drivers"
              >
                &lt;Press F2 to Select  and other details
              </button>
              <span className="px-2.5 py-0.5 bg-[#709DE5] text-slate-950 text-xs font-extrabold italic tracking-wide uppercase">
                DRIVER DETAILS
              </span>
            </div>

            {/* Optional F2 Drawer: Preserves Father Name, Driver TDS %, PIN/Country & Unlimited Co-Drivers without altering photo form */}
            {dShowOtherDetails && (
              <div className="mx-2 mb-1.5 p-3 bg-slate-100 border border-slate-300 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Father Name</label>
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Father Name"
                    value={dFatherName}
                    onChange={setDFatherName}
                    selectedValues={dMultiSelections.fatherName || []}
                    onChangeSelectedValues={(vals) =>
                      setDMultiSelections((prev) => ({ ...prev, fatherName: vals }))
                    }
                    options={Array.from(
                      new Set(drivers.map((d) => d.fatherName || '').filter(Boolean))
                    )}
                    storageKey="drc_driver_opt_father"
                    placeholder="S/o Father Name"
                    disabled={readOnly || blockLocks.drivers}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Driver TDS %</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="30"
                    value={dTdsPct}
                    onChange={(e) => setDTdsPct(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-400 bg-white font-mono-num"
                  />
                </div>
                <div className="md:col-span-2">
                  <PinCountryInputs
                    labelPrefix="Driver"
                    pinCode={dPinCode}
                    country={dCountry}
                    onPinChange={setDPinCode}
                    onCountryChange={setDCountry}
                    compact
                  />
                </div>
                <div className="md:col-span-4">
                  <MultiRoleEntitySelector
                    roleLabel="Driver"
                    mode={dMode}
                    onModeChange={setDMode}
                    rows={dAdditionalDrivers}
                    onChangeRows={setDAdditionalDrivers}
                    primarySummary={{
                      name: dName,
                      pan: dPan,
                      dlNo: dDl,
                      dlExpiry: dExp,
                      mobile: dPhone,
                      bankName: dBankName,
                      bankAccountNo: dBankAcc,
                      bankIfsc: dBankIfsc,
                      tdsRatePct: Number(dTdsPct) || 0,
                    }}
                    disabled={readOnly || blockLocks.drivers}
                  />
                </div>
              </div>
            )}

            <fieldset disabled={readOnly || blockLocks.drivers} className="contents">
              {/* EXACT PHOTO FORM STRUCTURE: Blue Inner FoxPro Panel with White Border & 14 Exact Rows */}
              <div className="mx-2 mb-2 bg-[#3478D7] border border-white/80 rounded-lg px-4 py-4 sm:px-8 sm:py-5">
                <div className="max-w-3xl mx-auto space-y-2 text-xs">
                  {/* 1. Name of Driver : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Name of Driver :
                    </label>
                    <div className="w-full sm:w-[58%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Name of Driver :"
                        required
                        value={dName}
                        onChange={setDName}
                        selectedValues={dMultiSelections.name || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, name: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.name || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_name"
                        searchPlaceholder="Search Driver Name (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 2. Driver's Contact No.: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Driver&apos;s Contact No.:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Driver's Contact No.:"
                        value={dPhone}
                        onChange={setDPhone}
                        selectedValues={dMultiSelections.phone || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, phone: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.phone || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_contact"
                        searchPlaceholder="Search Contact No (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 3. Driver's Licence No..: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Driver&apos;s Licence No..:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Driver's Licence No..:"
                        required
                        uppercase
                        value={dDl}
                        onChange={(val) => setDDl(val.toUpperCase())}
                        selectedValues={dMultiSelections.dlNo || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, dlNo: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.dlNo || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_dlno"
                        searchPlaceholder="Search Licence No (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 4. Drvr. Licence validity : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Drvr. Licence validity :
                    </label>
                    <div className="w-full sm:w-[28%]">
                      <input
                        type="date"
                        aria-label="Drvr. Licence validity :"
                        required
                        value={dExp}
                        onChange={(e) => setDExp(e.target.value)}
                        className="w-full h-[26px] px-2 bg-white text-slate-950 border border-slate-600 rounded-none font-mono-num text-xs focus:outline-none focus:ring-2 focus:ring-cyan-400"
                      />
                    </div>
                  </div>

                  {/* 5. Adhar No: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Adhar No:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Adhar No:"
                        value={dAadhaar}
                        onChange={setDAadhaar}
                        selectedValues={dMultiSelections.aadhaarNo || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, aadhaarNo: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.aadhaarNo || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_aadhaar"
                        searchPlaceholder="Search Adhar No (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 6. Voter ID: */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Voter ID:
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Voter ID:"
                        uppercase
                        value={dVoterId}
                        onChange={(val) => setDVoterId(val.toUpperCase())}
                        selectedValues={dMultiSelections.voterId || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, voterId: vals }))
                        }
                        options={Array.from(
                          new Set(
                            drivers
                              .map((d) => {
                                const ex = (d.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.voterId === 'string' ? ex.voterId : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_driver_opt_voterid"
                        searchPlaceholder="Search Voter ID (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 7. PAN NO */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      PAN NO
                    </label>
                    <div className="w-full sm:w-[36%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="PAN NO"
                        uppercase
                        value={dPan}
                        onChange={(val) => setDPan(val.toUpperCase())}
                        selectedValues={dMultiSelections.pan || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, pan: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.panNo || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_pan"
                        searchPlaceholder="Search PAN NO (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 8. Driver's Address : (4-line height matching photo) */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Driver&apos;s Address :
                    </label>
                    <div className="w-full sm:w-[92%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Driver's Address :"
                        multiline
                        rows={4}
                        value={dAddr}
                        onChange={setDAddr}
                        selectedValues={dMultiSelections.address || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, address: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.address || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_address"
                        searchPlaceholder="Search Address / City (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* Spacer before Bank block (matches FoxPro photo spacing) */}
                  <div className="pt-2.5" />

                  {/* 9. Bank Name */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank Name
                    </label>
                    <div className="w-full sm:w-[66%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Name"
                        value={dBankName}
                        onChange={setDBankName}
                        selectedValues={dMultiSelections.bankName || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, bankName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            [
                              ...effectiveBankNames,
                              ...drivers.map((d) => d.bankName || ''),
                            ].filter(Boolean)
                          )
                        )}
                        storageKey="drc_driver_opt_bankname"
                        onAddOption={(v) => addDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        onEditOption={(o, n) => editDropdownItem(ownerUid, effectiveCompany, 'bankNames', o, n)}
                        onDeleteOption={(v) => deleteDropdownItem(ownerUid, effectiveCompany, 'bankNames', v)}
                        searchPlaceholder="Search Bank Name (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 10. Bank Address (2-line box matching photo) */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank Address
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank Address"
                        multiline
                        rows={2}
                        value={dBankAddress}
                        onChange={setDBankAddress}
                        selectedValues={dMultiSelections.bankAddress || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, bankAddress: vals }))
                        }
                        options={Array.from(
                          new Set(
                            drivers
                              .map((d) => {
                                const ex = (d.extra_data || {}) as Record<string, unknown>;
                                return typeof ex.bankAddress === 'string' ? ex.bankAddress : '';
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_driver_opt_bankaddr"
                        searchPlaceholder="Search Bank Address / Branch (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 11. Bank A/c No. */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Bank A/c No.
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Bank A/c No."
                        value={dBankAcc}
                        onChange={setDBankAcc}
                        selectedValues={dMultiSelections.bankAccountNo || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, bankAccountNo: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.bankAccountNo || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_bankacc"
                        searchPlaceholder="Search Bank A/c No. (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 12. IFSC Code : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      IFSC Code :
                    </label>
                    <div className="w-full sm:w-[84%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="IFSC Code :"
                        uppercase
                        value={dBankIfsc}
                        onChange={(val) => setDBankIfsc(val.toUpperCase())}
                        selectedValues={dMultiSelections.bankIfsc || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, bankIfsc: vals }))
                        }
                        options={Array.from(
                          new Set(drivers.map((d) => d.bankIfsc || '').filter(Boolean))
                        )}
                        storageKey="drc_driver_opt_ifsc"
                        searchPlaceholder="Search IFSC Code (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 13. Edit Name : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-start gap-2 pt-1">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Edit Name :
                    </label>
                    <div className="w-full sm:w-[56%]">
                      <UnlimitedSearchMultiSelect
                        ariaLabel="Edit Name :"
                        value={dEditName}
                        onChange={(val) => setDEditName(val)}
                        selectedValues={dMultiSelections.editName || []}
                        onChangeSelectedValues={(vals) =>
                          setDMultiSelections((prev) => ({ ...prev, editName: vals }))
                        }
                        options={Array.from(
                          new Set(
                            drivers
                              .flatMap((d) => {
                                const ex = (d.extra_data || {}) as Record<string, unknown>;
                                return [
                                  typeof ex.editName === 'string' ? ex.editName : '',
                                  d.name || '',
                                ];
                              })
                              .filter(Boolean)
                          )
                        )}
                        storageKey="drc_driver_opt_editname"
                        searchPlaceholder="Search Edit Name (Unlimited)..."
                        disabled={readOnly || blockLocks.drivers}
                      />
                    </div>
                  </div>

                  {/* 14. Save (Y/N) : */}
                  <div className="grid grid-cols-[140px_1fr] sm:grid-cols-[175px_1fr] items-center gap-2 pt-1">
                    <label className="text-right font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] leading-[26px]">
                      Save (Y/N) :
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="text"
                        aria-label="Save (Y/N) :"
                        maxLength={1}
                        value={dSaveYn}
                        onChange={(e) => {
                          const ch = e.target.value.trim().toUpperCase();
                          if (ch === 'N') setDSaveYn('N');
                          else if (ch === 'Y' || ch === '') setDSaveYn('Y');
                        }}
                        onKeyDown={(e) => {
                          const k = e.key.toLowerCase();
                          if (k === 'y') {
                            e.preventDefault();
                            setDSaveYn('Y');
                          } else if (k === 'n') {
                            e.preventDefault();
                            setDSaveYn('N');
                          }
                        }}
                        className="w-9 h-[26px] bg-white text-slate-950 text-center font-extrabold text-xs border border-slate-600 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 uppercase"
                      />
                      {editingDriverId && (
                        <button
                          type="button"
                          onClick={resetDriverForm}
                          className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-900 border border-slate-500 text-xs font-bold cursor-pointer"
                        >
                          Cancel Edit
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={readOnly || blockLocks.drivers}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white border border-white/60 text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {editingDriverId ? 'Update Driver' : 'Save Driver'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </fieldset>
          </form>

          <div ref={savedListRef} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredDrivers}
              columns={driverColumns}
              getRowId={(d) => d.id}
              defaultPageSize={50}
              emptyMessage="No drivers matching search."
            />
          </div>
        </div>
      )}

      <CameraPodQrScannerModal
        open={scanStudioOpen}
        mode="both"
        title={`Interactive Scan Studio — ${scanStudioRole} KYC & Document OCR`}
        onClose={() => setScanStudioOpen(false)}
        onCapturePodImage={(dataUrl, fileName) => {
          const file = dataUrlToFile(dataUrl, fileName || `kyc-scan-${Date.now()}.jpg`);
          if (!file) return;
          if (scanStudioRole === 'Party') {
            setKycScanning(true);
            void extractKycFieldsFromDocument({
              fileOrDataUrl: dataUrl,
              entityRole: 'Broker',
              onStatus: (m) => setKycScanStatus(m),
              allowOnlineAi: Boolean(company?.backgroundAiEnabled),
            })
              .then((ext) => {
                if (ext.name && !pName.trim()) setPName(ext.name.trim());
                if (ext.gstin) {
                  setPGstin(ext.gstin.trim().toUpperCase());
                  const inf = inferGstStateCodeAndName({ gstin: ext.gstin, address: pAddr });
                  if (inf.code) {
                    setPStateCode(inf.code);
                    setPStateName(inf.name);
                  }
                }
                if (ext.panNo) setPPan(ext.panNo.trim().toUpperCase());
                if (ext.phone) setPPhone(ext.phone.trim());
                if (ext.address) setPAddr(ext.address.trim());
                if (ext.pinCode) setPPinCode(ext.pinCode.trim());
                setStatusMsg('Party KYC / GST document scanned cleanly via Interactive Scan Studio.');
              })
              .catch(() => setStatusMsg('Captured document image in Interactive Scan Studio.'))
              .finally(() => setKycScanning(false));
          } else {
            void handleScanKycDocument(file, scanStudioRole, 'Interactive Scan Studio');
          }
        }}
        onQrDecoded={(parsed) => {
          if (parsed.vehicleNo && tab === 'vehicles' && !vTruck.trim()) {
            setVTruck(parsed.vehicleNo);
          }
          setStatusMsg(`QR Verified inside Scan Studio: ${parsed.summary}`);
        }}
      />
    </div>
  );
};

export const MasterModule = React.memo(MasterModuleInner);
