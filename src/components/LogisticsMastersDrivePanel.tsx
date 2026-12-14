import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  Plus,
  Trash2,
  Truck,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  BRANCH_OPTIONS,
  BUSINESS_MODE_META,
  LogisticsDivisionCode,
  LogisticsDocket,
  LogisticsDriver,
  LogisticsInvoice,
  LogisticsLedgerEntry,
  LogisticsManifest,
  LogisticsParty,
  LogisticsVehicle,
  makeDivisionDocId,
} from '../types/erp';
import { removeDocument, restoreLogisticsBackupBundle, upsertDocument } from '../lib/firestoreStore';
import { daysUntilDate, formatDateDDMMYYYY } from '../lib/formatters';
import {
  downloadLogisticsMasterBackupFromDrive,
  DriveFileSummary,
  listLogisticsDriveBackupFiles,
  sealBackupPayloadWithSha256,
  unionMergeBackupBundles,
  uploadLogisticsMasterBackupToDrive,
  verifyBackupPayloadSha256,
} from '../lib/driveBackup';
import { isAuthorizedBackupDriveEmail, MASTER_ADMIN_EMAIL } from '../lib/firebase';
import { SearchableSelect } from './SearchableSelect';
import { EditableSearchSelect } from './EditableSearchSelect';
import {
  VEHICLE_BODY_TYPE_OPTIONS,
  VEHICLE_COLOR_OPTIONS,
  VEHICLE_MAKE_OPTIONS,
} from '../lib/dropdownMasterStore';
import {
  GST_STATE_CODE_OPTIONS,
  inferGstStateCodeAndName,
  validateIndianGstin,
  validateSafeUploadFile,
} from '../lib/gstinValidator';
import { GstinInputField } from './GstinInputField';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';
import { PinCountryInputs, useAutoPinLookup } from './CityPinCountryAutoFill';
import { SupportedCountry } from '../lib/postalPinLookup';
import {
  validateLogisticsDriverInput,
  validateLogisticsPartyInput,
  validateLogisticsVehicleInput,
} from '../lib/masterValidation';

interface LogisticsMastersDrivePanelProps {
  divisionMode?: LogisticsDivisionCode;
  subView: 'masters' | 'backup';
  ownerUid: string;
  activeBranchCode: string;
  parties: LogisticsParty[];
  vehicles: LogisticsVehicle[];
  drivers: LogisticsDriver[];
  dockets: LogisticsDocket[];
  manifests: LogisticsManifest[];
  invoices: LogisticsInvoice[];
  ledgers: LogisticsLedgerEntry[];
  connectedEmail: string | null;
  driveAccessToken: string | null;
  onConnectDrive: () => Promise<void>;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

export const LogisticsMastersDrivePanel: React.FC<LogisticsMastersDrivePanelProps> = ({
  divisionMode = 'LOGISTICS',
  subView,
  ownerUid,
  activeBranchCode,
  parties,
  vehicles,
  drivers,
  dockets,
  manifests,
  invoices,
  ledgers,
  connectedEmail,
  driveAccessToken,
  onConnectDrive,
  onShowConfirm,
}) => {
  const branch = activeBranchCode && activeBranchCode !== 'ALL' ? activeBranchCode : 'KOL-HQ';
  const divisionMeta = BUSINESS_MODE_META[divisionMode];
  const [masterTab, setMasterTab] = useState<'parties' | 'vehicles' | 'drivers'>('parties');

  // Party form
  const [pName, setPName] = useState('');
  const [pTransportName, setPTransportName] = useState('');
  const [pType, setPType] = useState<LogisticsParty['partyType']>('Customer');
  const [pGstin, setPGstin] = useState('');
  const [pPan, setPPan] = useState('');
  const [pAadhaar, setPAadhaar] = useState('');
  const [pPhone, setPPhone] = useState('');
  const [pAddress, setPAddress] = useState('');
  const [pCity, setPCity] = useState('');
  const [pStateCode, setPStateCode] = useState('19');
  const [pStateName, setPStateName] = useState('West Bengal');
  const [pPinCode, setPPinCode] = useState('');
  const [pCountry, setPCountry] = useState<SupportedCountry>('India');
  const [pEmail, setPEmail] = useState('');

  // Vehicle form
  const [vTruckNo, setVTruckNo] = useState('');
  const [vMake, setVMake] = useState('');
  const [vBodyType, setVBodyType] = useState('14FT Closed Container');
  const [vColor, setVColor] = useState('');
  const [vType, setVType] = useState('14FT Closed Container');
  const [vOwner, setVOwner] = useState('');
  const [vPhone, setVPhone] = useState('');
  const [vEngine, setVEngine] = useState('');
  const [vChassis, setVChassis] = useState('');
  const [vFit, setVFit] = useState('');
  const [vIns, setVIns] = useState('');
  const [vPermit, setVPermit] = useState('');
  const [vTax, setVTax] = useState('');
  const [vPuc, setVPuc] = useState('');

  // Driver form
  const [dName, setDName] = useState('');
  const [dFatherName, setDFatherName] = useState('');
  const [dDlNo, setDDlNo] = useState('');
  const [dDlExp, setDDlExp] = useState('');
  const [dPhone, setDPhone] = useState('');
  const [dAadhaar, setDAadhaar] = useState('');
  const [dPan, setDPan] = useState('');
  const [dAddr, setDAddr] = useState('');
  const [dPinCode, setDPinCode] = useState('');
  const [dCountry, setDCountry] = useState<SupportedCountry>('India');

  useAutoPinLookup(pAddress, pPinCode, pCountry, (pin, country) => {
    setPPinCode(pin);
    setPCountry(country);
  });
  useAutoPinLookup(dAddr, dPinCode, dCountry, (pin, country) => {
    setDPinCode(pin);
    setDCountry(country);
  });

  // Drive backup state
  const [driveStatus, setDriveStatus] = useState<string | null>(null);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveFileSummary[]>([]);

  const handleSaveParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim()) return;
    const validation = validateLogisticsPartyInput({
      existingParties: parties,
      name: pName,
      transportName: pTransportName,
      partyType: pType,
      gstin: pGstin,
      pan: pPan,
      aadhaarNo: pAadhaar,
      phone: pPhone,
      email: pEmail,
      address: pAddress,
      city: pCity,
      pinCode: pPinCode,
      country: pCountry,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setDriveStatus(`Blocked Save (${divisionMeta.shortLabel} Party): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const inferredState = inferGstStateCodeAndName({ gstin: norm.gstin, address: norm.address });
    const finalStateCode = (pStateCode || inferredState.code || '').trim();
    const matchedOpt = GST_STATE_CODE_OPTIONS.find((s) => s.code === finalStateCode);
    const finalStateName = pStateName.trim() || matchedOpt?.name || inferredState.name || '';
    const id = makeDivisionDocId(divisionMode, 'lpty');
    await upsertDocument(
      'logistics_parties',
      id,
      {
        name: norm.name,
        ...(norm.transportName ? { transportName: norm.transportName } : {}),
        partyType: pType,
        gstin: norm.gstin,
        ...(norm.pan ? { pan: norm.pan } : {}),
        ...(norm.aadhaarNo ? { aadhaarNo: norm.aadhaarNo } : {}),
        phone: norm.phone,
        address: norm.address,
        ...(norm.city ? { city: norm.city } : {}),
        ...(finalStateCode ? { stateCode: finalStateCode, gstStateCode: finalStateCode } : {}),
        ...(finalStateName ? { stateName: finalStateName, gstStateName: finalStateName } : {}),
        pinCode: norm.pinCode,
        country: pCountry,
        email: norm.email,
        branchCode: branch,
        openingBalance: 0,
        currentBalance: 0,
        balanceType: 'Dr',
        ownerUid,
      },
      true
    );
    playVerifiedBeep();
    setDriveStatus(`Saved ${divisionMeta.shortLabel} Party "${norm.name}" (${pType}).`);
    setPName('');
    setPTransportName('');
    setPGstin('');
    setPPan('');
    setPAadhaar('');
    setPPhone('');
    setPAddress('');
    setPCity('');
    setPPinCode('');
    setPCountry('India');
    setPEmail('');
  };

  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vTruckNo.trim() || !vOwner.trim()) return;
    const validation = validateLogisticsVehicleInput({
      existingVehicles: vehicles,
      truckNo: vTruckNo,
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
      setDriveStatus(`Blocked Save (Logistics Vehicle): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const id = makeDivisionDocId(divisionMode, 'lveh');
    await upsertDocument(
      'logistics_vehicles',
      id,
      {
        truckNo: norm.truckNo,
        vehicleMake: norm.vehicleMake,
        bodyType: norm.bodyType,
        vehicleColor: norm.vehicleColor,
        vehicleType: norm.vehicleType || norm.bodyType,
        ownerName: norm.ownerName,
        ownerPhone: norm.ownerPhone,
        ...(norm.engineNo ? { engineNo: norm.engineNo } : {}),
        ...(norm.chassisNo ? { chassisNo: norm.chassisNo } : {}),
        fitnessExpiry: vFit,
        insuranceExpiry: vIns,
        permitExpiry: vPermit,
        roadTaxExpiry: vTax,
        pucExpiry: vPuc,
        branchCode: branch,
        ownerUid,
      },
      true
    );
    playVerifiedBeep();
    setDriveStatus(`Saved Logistics Vehicle "${norm.truckNo}".`);
    setVTruckNo('');
    setVMake('');
    setVColor('');
    setVOwner('');
    setVPhone('');
    setVEngine('');
    setVChassis('');
  };

  const handleSaveDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dName.trim() || !dDlNo.trim()) return;
    const validation = validateLogisticsDriverInput({
      existingDrivers: drivers,
      name: dName,
      fatherName: dFatherName,
      dlNo: dDlNo,
      dlExpiry: dDlExp,
      phone: dPhone,
      address: dAddr,
      pinCode: dPinCode,
      country: dCountry,
      aadhaarNo: dAadhaar,
      panNo: dPan,
    });
    if (!validation.ok || !validation.normalized) {
      playAlertBeep();
      setDriveStatus(`Blocked Save (${divisionMeta.shortLabel} Driver): ${validation.errors.join(' · ')}`);
      return;
    }
    const norm = validation.normalized;
    const id = makeDivisionDocId(divisionMode, 'ldrv');
    await upsertDocument(
      'logistics_drivers',
      id,
      {
        name: norm.name,
        ...(norm.fatherName ? { fatherName: norm.fatherName } : {}),
        dlNo: norm.dlNo,
        dlExpiry: norm.dlExpiry,
        phone: norm.phone,
        ...(norm.aadhaarNo ? { aadhaarNo: norm.aadhaarNo } : {}),
        ...(norm.panNo ? { panNo: norm.panNo } : {}),
        address: norm.address,
        pinCode: norm.pinCode,
        country: dCountry,
        branchCode: branch,
        ownerUid,
      },
      true
    );
    playVerifiedBeep();
    setDriveStatus(`Saved ${divisionMeta.shortLabel} Driver "${norm.name}".`);
    setDName('');
    setDFatherName('');
    setDDlNo('');
    setDDlExp('');
    setDPhone('');
    setDAadhaar('');
    setDPan('');
    setDAddr('');
    setDPinCode('');
    setDCountry('India');
  };

  const buildLogisticsBundle = () => ({
    division: 'LOGISTICS_DIVISION',
    exportedAt: new Date().toISOString(),
    logistics_parties: parties,
    logistics_vehicles: vehicles,
    logistics_drivers: drivers,
    logistics_dockets: dockets,
    logistics_manifests: manifests,
    logistics_invoices: invoices,
    logistics_ledgers: ledgers,
  });

  const handleDriveBackupNow = async () => {
    if (!driveAccessToken) {
      await onConnectDrive();
      return;
    }
    if (connectedEmail && !isAuthorizedBackupDriveEmail(connectedEmail)) {
      playAlertBeep();
      setDriveStatus(
        `Drive Security Lock: Sync & Restore restricted strictly to ${MASTER_ADMIN_EMAIL} (connected: ${connectedEmail}).`
      );
      return;
    }
    setDriveBusy(true);
    setDriveStatus(null);
    try {
      const existingRemote = await downloadLogisticsMasterBackupFromDrive(
        driveAccessToken,
        connectedEmail
      ).catch(() => null);
      const mergedPayload = unionMergeBackupBundles(buildLogisticsBundle(), existingRemote);
      const res = await uploadLogisticsMasterBackupToDrive(
        driveAccessToken,
        mergedPayload,
        connectedEmail
      );
      const files = await listLogisticsDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
      playVerifiedBeep();
      setDriveStatus(
        `Union-merged & SHA-256 sealed (${res.sha256.slice(0, 12)}…) to DOLPHIN_LOGISTICS_DIVISION_BACKUP/${res.name} (${Math.max(1, Math.round(res.compressedBytes / 1024))} KB)`
      );
    } catch (err) {
      playAlertBeep();
      setDriveStatus(err instanceof Error ? err.message : 'Logistics Drive backup failed.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDriveRestoreNow = async () => {
    if (!driveAccessToken) {
      await onConnectDrive();
      return;
    }
    if (connectedEmail && !isAuthorizedBackupDriveEmail(connectedEmail)) {
      playAlertBeep();
      setDriveStatus(
        `Drive Security Lock: Restore restricted strictly to ${MASTER_ADMIN_EMAIL} (connected: ${connectedEmail}).`
      );
      return;
    }
    setDriveBusy(true);
    setDriveStatus(null);
    try {
      const payload = await downloadLogisticsMasterBackupFromDrive(
        driveAccessToken,
        connectedEmail
      );
      if (!payload) {
        setDriveStatus('No Logistics backup file found inside DOLPHIN_LOGISTICS_DIVISION_BACKUP.');
        return;
      }
      await restoreLogisticsBackupBundle(payload);
      playVerifiedBeep();
      setDriveStatus(
        'Logistics Division data verified (SHA-256) & union-restored cleanly from DOLPHIN_LOGISTICS_DIVISION_BACKUP.'
      );
    } catch (err) {
      playAlertBeep();
      setDriveStatus(err instanceof Error ? err.message : 'Logistics Drive restore failed.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleLocalJsonExport = async () => {
    const sealed = await sealBackupPayloadWithSha256(
      buildLogisticsBundle(),
      connectedEmail || MASTER_ADMIN_EMAIL
    );
    const blob = new Blob([JSON.stringify(sealed.sealedPayload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DRC_Logistics_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setDriveStatus(`Exported SHA-256 sealed Logistics JSON (${sealed.sha256.slice(0, 12)}…).`);
  };

  const handleLocalJsonImport = async (file: File | undefined) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'json_backup');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveStatus(uploadCheck.reason || 'Blocked unsupported backup file.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const sealCheck = await verifyBackupPayloadSha256(parsed);
      if (sealCheck.hasSeal && !sealCheck.valid) {
        playAlertBeep();
        setDriveStatus(sealCheck.reason || 'Blocked tampered backup: SHA-256 mismatch.');
        return;
      }
      await restoreLogisticsBackupBundle(parsed);
      playVerifiedBeep();
      setDriveStatus(
        `Imported & verified Logistics backup "${file.name}" successfully${sealCheck.hasSeal ? ` (SHA-256 ${sealCheck.expectedSha256?.slice(0, 10)}…)` : ''}.`
      );
    } catch (err) {
      playAlertBeep();
      setDriveStatus(err instanceof Error ? err.message : 'Invalid Logistics JSON backup file.');
    }
  };

  return (
    <div className="space-y-4">
      {subView === 'masters' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'parties', label: `Parties & Brokers (${parties.length})`, icon: Users },
              { id: 'vehicles', label: `Line-Haul Vehicles (${vehicles.length})`, icon: Truck },
              { id: 'drivers', label: `Drivers (${drivers.length})`, icon: UserCheck },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMasterTab(t.id as 'parties' | 'vehicles' | 'drivers')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-extrabold cursor-pointer ${
                    masterTab === t.id
                      ? 'bg-[#0F766E] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {driveStatus && (
            <div
              className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
                /^Blocked\b/i.test(driveStatus)
                  ? 'bg-red-50 border-red-300 text-red-900'
                  : 'bg-teal-50 border-teal-200 text-teal-900'
              }`}
            >
              <span>{driveStatus}</span>
              <button
                type="button"
                onClick={() => setDriveStatus(null)}
                className="text-[11px] font-extrabold underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {masterTab === 'parties' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <form
                onSubmit={handleSaveParty}
                className="xl:col-span-4 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-sm"
              >
                <h4 className="font-extrabold text-slate-900">Add {divisionMeta.shortLabel} Party / Broker</h4>
                <input
                  required
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  placeholder="Party / Company / Broker Name*"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-semibold"
                />
                <input
                  value={pTransportName}
                  onChange={(e) => setPTransportName(e.target.value)}
                  placeholder="Transport / Agency Name (if Broker/Vendor)"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <div className="grid grid-cols-2 gap-2">
                  <SearchableSelect
                    ariaLabel="Logistics Party Type"
                    value={pType}
                    onChange={(val) => setPType(val as LogisticsParty['partyType'])}
                    options={[
                      { value: 'Broker', label: 'Broker' },
                      { value: 'Consignee', label: 'Consignee' },
                      { value: 'Consignor', label: 'Consignor' },
                      { value: 'Customer', label: 'Customer (TBB)' },
                      { value: 'DeliveryAgent', label: 'Delivery Agent' },
                      { value: 'Vendor', label: 'Vendor' },
                    ]}
                    triggerClassName="!py-1.5 !font-bold"
                  />
                  <input
                    value={pPhone}
                    onChange={(e) => setPPhone(e.target.value)}
                    placeholder="Phone / Mobile"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <GstinInputField
                  label="GSTIN (optional)"
                  value={pGstin}
                  onChange={(val) => {
                    setPGstin(val);
                    const inf = inferGstStateCodeAndName({ gstin: val, address: pAddress });
                    if (inf.code) setPStateCode(inf.code);
                    if (inf.name) setPStateName(inf.name);
                  }}
                  placeholder="15-char GSTIN (optional)"
                  compact
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={pPan}
                    onChange={(e) => setPPan(e.target.value.toUpperCase())}
                    placeholder="PAN No (10-char)"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                  />
                  <input
                    value={pAadhaar}
                    onChange={(e) => setPAadhaar(e.target.value)}
                    placeholder="Aadhaar / ID No"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <input
                  value={pEmail}
                  onChange={(e) => setPEmail(e.target.value)}
                  placeholder="Email ID (optional)"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <input
                  value={pAddress}
                  onChange={(e) => setPAddress(e.target.value)}
                  placeholder="Street Address"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={pCity}
                    onChange={(e) => setPCity(e.target.value)}
                    placeholder="City / Town"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                  />
                  <SearchableSelect
                    ariaLabel="State Code & Name"
                    value={pStateCode}
                    onChange={(code) => {
                      setPStateCode(code);
                      const opt = GST_STATE_CODE_OPTIONS.find((s) => s.code === code);
                      if (opt) setPStateName(opt.name);
                    }}
                    options={GST_STATE_CODE_OPTIONS.map((s) => ({
                      value: s.code,
                      label: `${s.code} - ${s.name}`,
                    }))}
                    triggerClassName="!py-1.5"
                    searchPlaceholder="Search state..."
                  />
                </div>
                <PinCountryInputs
                  pinCode={pPinCode}
                  country={pCountry}
                  onPinChange={setPPinCode}
                  onCountryChange={setPCountry}
                  compact
                />
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] text-white font-extrabold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Save {divisionMeta.shortLabel} Party</span>
                </button>
              </form>

              <div className="xl:col-span-8 bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-sm">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left">Name &amp; Transport</th>
                      <th className="px-3 py-2 text-left">Type</th>
                      <th className="px-3 py-2 text-left">City / State / PIN</th>
                      <th className="px-3 py-2 text-left">Phone &amp; Email</th>
                      <th className="px-3 py-2 text-left">GSTIN / PAN</th>
                      <th className="px-3 py-2 text-right">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parties.map((p) => (
                      <tr key={p.id}>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900">{p.name}</div>
                          {p.transportName && (
                            <div className="text-[10px] font-semibold text-indigo-700">{p.transportName}</div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <span className="px-2 py-0.5 rounded bg-teal-50 text-teal-800 text-[10px] font-bold">
                            {p.partyType}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-700">
                          {[p.city, p.stateName, p.pinCode].filter(Boolean).join(', ') || p.address || '-'}
                        </td>
                        <td className="px-3 py-2 font-mono-num text-[11px]">
                          {p.phone || '-'} {p.email ? `· ${p.email}` : ''}
                        </td>
                        <td className="px-3 py-2 font-mono-num text-[11px]">
                          <div>{p.gstin || 'URD'}</div>
                          {p.pan && <div className="text-[10px] text-slate-500">PAN: {p.pan}</div>}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onShowConfirm({
                                title: `Delete ${p.name}?`,
                                description: 'Removes party from isolated Logistics Masters.',
                                confirmLabel: 'Delete',
                                variant: 'danger',
                                onConfirm: () => removeDocument('logistics_parties', p.id),
                              })
                            }
                            className="p-1.5 rounded bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {masterTab === 'vehicles' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <form
                onSubmit={handleSaveVehicle}
                className="xl:col-span-4 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-sm"
              >
                <h4 className="font-extrabold text-slate-900">Add Logistics Fleet / Pickup Vehicle</h4>
                <input
                  required
                  value={vTruckNo}
                  onChange={(e) => setVTruckNo(e.target.value.toUpperCase())}
                  placeholder="Vehicle Reg No (e.g. WB23C6597)*"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num font-bold"
                />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Vehicle Make</label>
                    <EditableSearchSelect
                      value={vMake}
                      onChange={setVMake}
                      options={VEHICLE_MAKE_OPTIONS}
                      placeholder="Tata / Ashok Leyland / Eicher..."
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Vehicle Color</label>
                    <EditableSearchSelect
                      value={vColor}
                      onChange={setVColor}
                      options={VEHICLE_COLOR_OPTIONS}
                      placeholder="Color..."
                    />
                  </div>
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-500">Body Type / Capacity</label>
                  <EditableSearchSelect
                    value={vBodyType}
                    onChange={(val) => {
                      setVBodyType(val);
                      if (val) setVType(val);
                    }}
                    options={VEHICLE_BODY_TYPE_OPTIONS}
                    placeholder="Full Dala / Closed Container / Pickup..."
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    value={vOwner}
                    onChange={(e) => setVOwner(e.target.value)}
                    placeholder="Owner Name*"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                  />
                  <input
                    value={vPhone}
                    onChange={(e) => setVPhone(e.target.value)}
                    placeholder="Owner Phone"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={vEngine}
                    onChange={(e) => setVEngine(e.target.value.toUpperCase())}
                    placeholder="Engine No"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                  />
                  <input
                    value={vChassis}
                    onChange={(e) => setVChassis(e.target.value.toUpperCase())}
                    placeholder="Chassis No"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Fitness Expiry</label>
                    <input type="date" value={vFit} onChange={(e) => setVFit(e.target.value)} className="w-full px-2 py-1 rounded border border-slate-300" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Insurance Expiry</label>
                    <input type="date" value={vIns} onChange={(e) => setVIns(e.target.value)} className="w-full px-2 py-1 rounded border border-slate-300" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Permit Expiry</label>
                    <input type="date" value={vPermit} onChange={(e) => setVPermit(e.target.value)} className="w-full px-2 py-1 rounded border border-slate-300" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">Road Tax Expiry</label>
                    <input type="date" value={vTax} onChange={(e) => setVTax(e.target.value)} className="w-full px-2 py-1 rounded border border-slate-300" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500">PUC Expiry</label>
                    <input type="date" value={vPuc} onChange={(e) => setVPuc(e.target.value)} className="w-full px-2 py-1 rounded border border-slate-300" />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] text-white font-extrabold cursor-pointer"
                >
                  Save Logistics Vehicle
                </button>
              </form>

              <div className="xl:col-span-8 bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-sm">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left">Truck No</th>
                      <th className="px-3 py-2 text-left">Owner / Phone</th>
                      <th className="px-3 py-2 text-left">Compliance (15d Alert)</th>
                      <th className="px-3 py-2 text-right">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vehicles.map((v) => {
                      const hasAlert = [v.fitnessExpiry, v.insuranceExpiry, v.permitExpiry, v.roadTaxExpiry, v.pucExpiry].some(
                        (dt) => {
                          const d = daysUntilDate(dt);
                          return d !== null && d <= 15;
                        }
                      );
                      return (
                        <tr key={v.id} className={hasAlert ? 'bg-red-50/60' : ''}>
                          <td className="px-3 py-2 font-mono-num font-extrabold text-[#0F766E]">
                            {v.truckNo}
                            <div className="text-[11px] font-normal text-slate-500">
                              {[v.vehicleMake, v.bodyType || v.vehicleType, v.vehicleColor].filter(Boolean).join(' · ')}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-bold">{v.ownerName}</div>
                            <div className="text-[11px] text-slate-500">{v.ownerPhone || '-'}</div>
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {hasAlert ? (
                              <span className="inline-flex items-center gap-1 text-red-700 font-bold">
                                <AlertTriangle className="w-3.5 h-3.5" /> Due / Expired within 15 days
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Papers Valid
                              </span>
                            )}
                            <div className="text-slate-500 mt-0.5">
                              Fit:{formatDateDDMMYYYY(v.fitnessExpiry)} | Ins:{formatDateDDMMYYYY(v.insuranceExpiry)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                onShowConfirm({
                                  title: `Delete Vehicle ${v.truckNo}?`,
                                  description: 'Removes vehicle from isolated Logistics Masters.',
                                  confirmLabel: 'Delete',
                                  variant: 'danger',
                                  onConfirm: () => removeDocument('logistics_vehicles', v.id),
                                })
                              }
                              className="p-1.5 rounded bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                              title="Delete Vehicle"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {masterTab === 'drivers' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <form
                onSubmit={handleSaveDriver}
                className="xl:col-span-4 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-sm"
              >
                <h4 className="font-extrabold text-slate-900">Add {divisionMeta.shortLabel} Driver</h4>
                <input
                  required
                  value={dName}
                  onChange={(e) => setDName(e.target.value)}
                  placeholder="Driver Name*"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-semibold"
                />
                <input
                  value={dFatherName}
                  onChange={(e) => setDFatherName(e.target.value)}
                  placeholder="Father Name (S/o)"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <input
                  required
                  value={dDlNo}
                  onChange={(e) => setDDlNo(e.target.value.toUpperCase())}
                  placeholder="Driving License No*"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
                <div>
                  <label className="text-[10px] font-bold text-slate-500">D/L Expiry Date*</label>
                  <input
                    type="date"
                    required
                    value={dDlExp}
                    onChange={(e) => setDDlExp(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                  />
                </div>
                <input
                  value={dPhone}
                  onChange={(e) => setDPhone(e.target.value)}
                  placeholder="Mobile No"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={dAadhaar}
                    onChange={(e) => setDAadhaar(e.target.value)}
                    placeholder="Aadhaar / ID No"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                  <input
                    value={dPan}
                    onChange={(e) => setDPan(e.target.value.toUpperCase())}
                    placeholder="PAN No"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                  />
                </div>
                <input
                  value={dAddr}
                  onChange={(e) => setDAddr(e.target.value)}
                  placeholder="Address / City (auto-fills PIN)"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
                <PinCountryInputs
                  pinCode={dPinCode}
                  country={dCountry}
                  onPinChange={setDPinCode}
                  onCountryChange={setDCountry}
                  compact
                />
                <button
                  type="submit"
                  className="w-full py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] text-white font-extrabold cursor-pointer"
                >
                  Save {divisionMeta.shortLabel} Driver
                </button>
              </form>

              <div className="xl:col-span-8 bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-sm">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left">Driver &amp; Father Name</th>
                      <th className="px-3 py-2 text-left">D/L No &amp; Expiry</th>
                      <th className="px-3 py-2 text-left">Aadhaar / PAN</th>
                      <th className="px-3 py-2 text-left">Phone</th>
                      <th className="px-3 py-2 text-right">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {drivers.map((dr) => {
                      const days = daysUntilDate(dr.dlExpiry);
                      const isAlert = days !== null && days <= 15;
                      return (
                        <tr key={dr.id} className={isAlert ? 'bg-red-50/60' : ''}>
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900">{dr.name}</div>
                            {dr.fatherName && <div className="text-[10px] text-slate-500">S/o {dr.fatherName}</div>}
                          </td>
                          <td className="px-3 py-2 font-mono-num">
                            <div>{dr.dlNo}</div>
                            <div className={`text-[11px] font-bold ${isAlert ? 'text-red-700' : 'text-emerald-700'}`}>
                              Exp: {formatDateDDMMYYYY(dr.dlExpiry)} {isAlert ? '(15d Alert!)' : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono-num text-[11px]">
                            <div>UID: {dr.aadhaarNo || '-'}</div>
                            {dr.panNo && <div className="text-[10px] text-slate-500">PAN: {dr.panNo}</div>}
                          </td>
                          <td className="px-3 py-2 font-mono-num">{dr.phone || '-'}</td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                onShowConfirm({
                                  title: `Delete Driver ${dr.name}?`,
                                  description: 'Removes driver from isolated Logistics Masters.',
                                  confirmLabel: 'Delete',
                                  variant: 'danger',
                                  onConfirm: () => removeDocument('logistics_drivers', dr.id),
                                })
                              }
                              className="p-1.5 rounded bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                              title="Delete Driver"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {subView === 'backup' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-[#0F766E]">
              <Cloud className="w-5 h-5" />
              <div>
                <h3 className="text-sm font-extrabold">
                  Separate {divisionMeta.shortLabel} Google Drive Backup ({divisionMeta.driveFilePrefix}_[Year].json)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Folder: <strong className="font-mono-num">DOLPHIN_LOGISTICS_DIVISION_BACKUP</strong> · Strictly isolated <code className="font-mono-num">drive.file</code> sandbox
                </p>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between">
              <span>
                Connected Gmail: <strong>{connectedEmail || 'Not connected yet'}</strong>
              </span>
              <button
                type="button"
                onClick={() => void onConnectDrive()}
                className="px-3 py-1 rounded bg-[#0D47A1] hover:bg-[#0B3B8C] text-white font-bold cursor-pointer"
              >
                {connectedEmail ? 'Switch Gmail' : 'Link Google Drive'}
              </button>
            </div>

            {driveStatus && (
              <div className="p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 font-semibold">
                {driveStatus}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={driveBusy}
                onClick={() => void handleDriveBackupNow()}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] text-white font-extrabold cursor-pointer disabled:opacity-50"
              >
                <CloudUpload className="w-4 h-4" />
                <span>{driveBusy ? 'Working...' : 'Backup Logistics to Drive'}</span>
              </button>
              <button
                type="button"
                disabled={driveBusy}
                onClick={() => void handleDriveRestoreNow()}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-extrabold cursor-pointer disabled:opacity-50"
              >
                <CloudDownload className="w-4 h-4" />
                <span>Restore from Drive Folder</span>
              </button>
            </div>

            <div className="pt-2 border-t border-slate-200 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleLocalJsonExport()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Logistics JSON</span>
              </button>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-bold cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Import Logistics JSON</span>
                <input
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={(e) => void handleLocalJsonImport(e.target.files?.[0])}
                />
              </label>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-2 text-xs">
            <h4 className="font-extrabold text-slate-900">
              Drive Folder Contents (DOLPHIN_LOGISTICS_DIVISION_BACKUP)
            </h4>
            <p className="text-[11px] text-slate-500">
              Subfolders: Docket_LR, LineHaul_Manifests, Logistics_Invoices_CN_DN, Godown_POD_Scans, Logistics_Ledgers · Active Hub Branches: {BRANCH_OPTIONS.length - 1}
            </p>
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {driveFiles.length === 0 ? (
                <p className="p-4 text-center text-slate-500">
                  Run Backup Logistics to Drive to view live cloud archive files here.
                </p>
              ) : (
                driveFiles.map((f) => (
                  <div key={f.id} className="px-3 py-2 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">{f.name}</div>
                      <div className="text-[10px] text-slate-500">{f.folderName}</div>
                    </div>
                    <span className="font-mono-num text-[11px] text-slate-600">
                      {f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} KB` : 'File'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
