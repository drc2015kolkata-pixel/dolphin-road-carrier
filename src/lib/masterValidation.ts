import {
  CompanyBankAccount,
  CompanyBranchOffice,
  ConsignmentNote,
  Driver,
  Invoice,
  LogisticsDriver,
  LogisticsParty,
  LogisticsVehicle,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import { matchesMasterFinancialYear } from './formatters';
import {
  isBillingCustomerType,
  normalizePartyMatchKey,
  normalizeTruckRegNo,
} from './partySeparation';
import { validateAndNormalizeContact } from './selfHealing';

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function normalizeDlNo(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function normalizeDlCompareKey(raw: string | undefined | null): string {
  return normalizeDlNo(raw).replace(/[^A-Z0-9]/g, '');
}

export function validateAadhaarOptional(raw: string | undefined | null): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const rawStr = String(raw || '').trim();
  if (!rawStr) return { valid: true, normalized: '' };
  const digits = rawStr.replace(/[\s\-]/g, '');
  if (!/^\d{12}$/.test(digits)) {
    return {
      valid: false,
      normalized: rawStr,
      error: 'Aadhaar Number must be 12 numeric digits.',
    };
  }
  return { valid: true, normalized: digits };
}

export function validateIfscOptional(raw: string | undefined | null): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const norm = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!norm) return { valid: true, normalized: '' };
  if (!IFSC_REGEX.test(norm)) {
    return {
      valid: false,
      normalized: norm,
      error: 'IFSC must be 11 characters (e.g. PUNB0123400).',
    };
  }
  return { valid: true, normalized: norm };
}

export function validatePinOptional(
  raw: string | undefined | null,
  country: string | undefined | null = 'India'
): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const norm = String(raw || '').trim();
  if (!norm) return { valid: true, normalized: '' };
  if (norm.length > 20) {
    return {
      valid: false,
      normalized: norm,
      error: 'PIN / Postal code must be at most 20 characters.',
    };
  }
  if ((country || 'India') === 'India' && !/^\d{6}$/.test(norm)) {
    return {
      valid: false,
      normalized: norm,
      error: 'Indian PIN code must be 6 digits (e.g. 700036).',
    };
  }
  return { valid: true, normalized: norm };
}

function checkStrMaxLen(val: string, maxLen: number, label: string, errors: string[]): void {
  if (val.length > maxLen) {
    errors.push(`${label} cannot exceed ${maxLen} characters.`);
  }
}

export interface MasterValidationOutcome<T> {
  ok: boolean;
  errors: string[];
  duplicateRecord?: unknown;
  normalized?: T;
}

export function validatePartyMasterInput(params: {
  existingParties: Party[];
  excludeId?: string | null;
  activeFy?: string;
  partyCode?: string;
  name: string;
  partyType: Party['partyType'];
  address?: string;
  city?: string;
  pinCode?: string;
  country?: string;
  gstin?: string;
  pan?: string;
  phone?: string;
  email?: string;
  contactPerson?: string;
  openingBalance?: number;
}): MasterValidationOutcome<{
  partyCode: string;
  name: string;
  address: string;
  city: string;
  pinCode: string;
  gstin: string;
  pan: string;
  phone: string;
  email: string;
  contactPerson: string;
  openingBalance: number;
}> {
  const errors: string[] = [];
  const name = String(params.name || '').trim();
  const partyCode = String(params.partyCode || '').trim().toUpperCase();
  const address = String(params.address || '').trim();
  const city = String(params.city || '').trim();
  const contactPerson = String(params.contactPerson || '').trim();

  if (!name) errors.push('Party Name is required.');
  checkStrMaxLen(name, 180, 'Party Name', errors);
  checkStrMaxLen(partyCode, 40, 'Party Code', errors);
  checkStrMaxLen(address, 400, 'Address', errors);
  checkStrMaxLen(city, 100, 'City', errors);
  checkStrMaxLen(contactPerson, 120, 'Contact Person', errors);

  const contactGuard = validateAndNormalizeContact({
    phone: params.phone,
    email: params.email,
    gstin: params.gstin,
    pan: params.pan,
  });
  if (!contactGuard.isClean) {
    errors.push(...contactGuard.warnings);
  }

  const pinChk = validatePinOptional(params.pinCode, params.country);
  if (!pinChk.valid && pinChk.error) errors.push(pinChk.error);

  const openingBalance = Number(params.openingBalance ?? 0);
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    errors.push('Opening Balance must be a non-negative number (use Dr/Cr selector for side).');
  }

  const fyPool = params.activeFy
    ? params.existingParties.filter((p) => matchesMasterFinancialYear(p.financialYear, params.activeFy!))
    : params.existingParties;
  const candNameKey = normalizePartyMatchKey(name);
  const candIsCustomer = isBillingCustomerType(params.partyType);

  let duplicateRecord: Party | undefined;
  for (const existing of fyPool) {
    if (params.excludeId && existing.id === params.excludeId) continue;
    if (partyCode && existing.partyCode && existing.partyCode.trim().toUpperCase() === partyCode) {
      duplicateRecord = existing;
      errors.push(`Duplicate Party Code "${partyCode}" already assigned to "${existing.name}".`);
      break;
    }
    const existIsCustomer = isBillingCustomerType(existing.partyType);
    const sameCategoryGroup =
      existing.partyType === params.partyType || (candIsCustomer && existIsCustomer);
    if (sameCategoryGroup && normalizePartyMatchKey(existing.name) === candNameKey) {
      duplicateRecord = existing;
      errors.push(
        `Duplicate Party: "${existing.name}" (${existing.partyType}) already exists in Master.`
      );
      break;
    }
    if (
      sameCategoryGroup &&
      contactGuard.normalizedGstin &&
      existing.gstin &&
      existing.gstin.trim().toUpperCase() === contactGuard.normalizedGstin
    ) {
      duplicateRecord = existing;
      errors.push(
        `Duplicate GSTIN "${contactGuard.normalizedGstin}" already registered under "${existing.name}" (${existing.partyType}).`
      );
      break;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      partyCode,
      name,
      address,
      city,
      pinCode: pinChk.normalized,
      gstin: contactGuard.normalizedGstin,
      pan: contactGuard.normalizedPan,
      phone: contactGuard.normalizedPhone,
      email: contactGuard.normalizedEmail,
      contactPerson,
      openingBalance: Number.isFinite(openingBalance) && openingBalance >= 0 ? openingBalance : 0,
    },
  };
}

export function validateOwnerMasterInput(params: {
  existingParties: Party[];
  excludeId?: string | null;
  activeFy?: string;
  primaryOwnerName: string;
  transportName?: string;
  secondOwnerName?: string;
  deedNo?: string;
  phone?: string;
  address?: string;
  pinCode?: string;
  country?: string;
  aadhaarNo?: string;
  pan?: string;
  gstin?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  tdsRatePct?: number;
  openingBalance?: number;
  additionalOwners?: Array<{
    ownerName: string;
    pan?: string;
    phone?: string;
    bankIfsc?: string;
  }>;
}): MasterValidationOutcome<{
  name: string;
  transportName: string;
  secondOwnerName: string;
  deedNo: string;
  phone: string;
  address: string;
  pinCode: string;
  aadhaarNo: string;
  pan: string;
  gstin: string;
  bankName: string;
  bankAccountNo: string;
  bankIfsc: string;
  tdsRatePct: number;
  openingBalance: number;
}> {
  const errors: string[] = [];
  const name = String(params.primaryOwnerName || '').trim();
  const transportName = String(params.transportName || '').trim();
  const secondOwnerName = String(params.secondOwnerName || '').trim();
  const deedNo = String(params.deedNo || '').trim().toUpperCase();
  const address = String(params.address || '').trim();
  const bankName = String(params.bankName || '').trim();
  const bankAccountNo = String(params.bankAccountNo || '').trim();

  if (!name) errors.push('Lorry Owner Name is required.');
  checkStrMaxLen(name, 180, 'Owner Name', errors);
  checkStrMaxLen(transportName, 180, 'Transport Name', errors);
  checkStrMaxLen(secondOwnerName, 180, '2nd Owner Name', errors);
  checkStrMaxLen(deedNo, 60, 'Deed No', errors);
  checkStrMaxLen(address, 400, 'Address', errors);
  checkStrMaxLen(bankName, 120, 'Bank Name', errors);
  checkStrMaxLen(bankAccountNo, 40, 'Bank Account No', errors);

  const contactGuard = validateAndNormalizeContact({
    phone: params.phone,
    gstin: params.gstin,
    pan: params.pan,
  });
  if (!contactGuard.isClean) errors.push(...contactGuard.warnings);

  const aadhaarChk = validateAadhaarOptional(params.aadhaarNo);
  if (!aadhaarChk.valid && aadhaarChk.error) errors.push(aadhaarChk.error);

  const ifscChk = validateIfscOptional(params.bankIfsc);
  if (!ifscChk.valid && ifscChk.error) errors.push(ifscChk.error);

  const pinChk = validatePinOptional(params.pinCode, params.country);
  if (!pinChk.valid && pinChk.error) errors.push(pinChk.error);

  const tds = Number(params.tdsRatePct ?? 0);
  if (!Number.isFinite(tds) || tds < 0 || tds > 30) {
    errors.push('Owner TDS % must be between 0% and 30%.');
  }

  const openingBalance = Number(params.openingBalance ?? 0);
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    errors.push('Owner Opening Balance must be non-negative.');
  }

  (params.additionalOwners || []).forEach((ao, idx) => {
    if (!ao.ownerName?.trim()) return;
    const subGuard = validateAndNormalizeContact({ phone: ao.phone, pan: ao.pan });
    if (!subGuard.isClean) {
      errors.push(`Co-Owner #${idx + 3} (${ao.ownerName}): ${subGuard.warnings.join(' · ')}`);
    }
    const subIfsc = validateIfscOptional(ao.bankIfsc);
    if (!subIfsc.valid && subIfsc.error) {
      errors.push(`Co-Owner #${idx + 3} (${ao.ownerName}): ${subIfsc.error}`);
    }
  });

  const fyPool = params.activeFy
    ? params.existingParties.filter((p) => matchesMasterFinancialYear(p.financialYear, params.activeFy!))
    : params.existingParties;
  const ownersPool = fyPool.filter((p) => p.partyType === 'TruckOwner');
  const candKey = normalizePartyMatchKey(name);

  let duplicateRecord: Party | undefined;
  for (const existing of ownersPool) {
    if (params.excludeId && existing.id === params.excludeId) continue;
    if (normalizePartyMatchKey(existing.firstOwnerName || existing.name) === candKey || normalizePartyMatchKey(existing.name) === candKey) {
      duplicateRecord = existing;
      errors.push(`Duplicate Lorry Owner "${existing.name}" already exists in OWNER.DBF.`);
      break;
    }
    if (contactGuard.normalizedPan && existing.pan && existing.pan.trim().toUpperCase() === contactGuard.normalizedPan) {
      duplicateRecord = existing;
      errors.push(`Duplicate Owner PAN "${contactGuard.normalizedPan}" already registered under "${existing.name}".`);
      break;
    }
    if (contactGuard.normalizedGstin && existing.gstin && existing.gstin.trim().toUpperCase() === contactGuard.normalizedGstin) {
      duplicateRecord = existing;
      errors.push(`Duplicate Owner GSTIN "${contactGuard.normalizedGstin}" already registered under "${existing.name}".`);
      break;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      name,
      transportName,
      secondOwnerName,
      deedNo,
      phone: contactGuard.normalizedPhone,
      address,
      pinCode: pinChk.normalized,
      aadhaarNo: aadhaarChk.normalized,
      pan: contactGuard.normalizedPan,
      gstin: contactGuard.normalizedGstin,
      bankName,
      bankAccountNo,
      bankIfsc: ifscChk.normalized,
      tdsRatePct: Number.isFinite(tds) ? tds : 0,
      openingBalance: Number.isFinite(openingBalance) && openingBalance >= 0 ? openingBalance : 0,
    },
  };
}

export function validateBrokerMasterInput(params: {
  existingParties: Party[];
  excludeId?: string | null;
  activeFy?: string;
  name: string;
  transportName?: string;
  phone?: string;
  address?: string;
  pinCode?: string;
  country?: string;
  gstin?: string;
  tradeLicenseNo?: string;
  aadhaarNo?: string;
  pan?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  tdsRatePct?: number;
  openingBalance?: number;
  additionalBrokers?: Array<{
    name: string;
    pan?: string;
    mobile?: string;
    bankIfsc?: string;
  }>;
}): MasterValidationOutcome<{
  name: string;
  transportName: string;
  phone: string;
  address: string;
  pinCode: string;
  gstin: string;
  tradeLicenseNo: string;
  aadhaarNo: string;
  pan: string;
  bankName: string;
  bankAccountNo: string;
  bankIfsc: string;
  tdsRatePct: number;
  openingBalance: number;
}> {
  const errors: string[] = [];
  const name = String(params.name || '').trim();
  const transportName = String(params.transportName || '').trim();
  const address = String(params.address || '').trim();
  const tradeLicenseNo = String(params.tradeLicenseNo || '').trim().toUpperCase();
  const bankName = String(params.bankName || '').trim();
  const bankAccountNo = String(params.bankAccountNo || '').trim();

  if (!name) errors.push('Broker Name is required.');
  checkStrMaxLen(name, 180, 'Broker Name', errors);
  checkStrMaxLen(transportName, 180, 'Transport Name', errors);
  checkStrMaxLen(address, 400, 'Address', errors);
  checkStrMaxLen(tradeLicenseNo, 60, 'Trade License No', errors);
  checkStrMaxLen(bankName, 120, 'Bank Name', errors);
  checkStrMaxLen(bankAccountNo, 40, 'Bank Account No', errors);

  const contactGuard = validateAndNormalizeContact({
    phone: params.phone,
    gstin: params.gstin,
    pan: params.pan,
  });
  if (!contactGuard.isClean) errors.push(...contactGuard.warnings);

  const aadhaarChk = validateAadhaarOptional(params.aadhaarNo);
  if (!aadhaarChk.valid && aadhaarChk.error) errors.push(aadhaarChk.error);

  const ifscChk = validateIfscOptional(params.bankIfsc);
  if (!ifscChk.valid && ifscChk.error) errors.push(ifscChk.error);

  const pinChk = validatePinOptional(params.pinCode, params.country);
  if (!pinChk.valid && pinChk.error) errors.push(pinChk.error);

  const tds = Number(params.tdsRatePct ?? 0);
  if (!Number.isFinite(tds) || tds < 0 || tds > 30) {
    errors.push('Broker TDS % must be between 0% and 30%.');
  }

  const openingBalance = Number(params.openingBalance ?? 0);
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    errors.push('Broker Opening Balance must be non-negative.');
  }

  (params.additionalBrokers || []).forEach((ab, idx) => {
    if (!ab.name?.trim()) return;
    const subGuard = validateAndNormalizeContact({ phone: ab.mobile, pan: ab.pan });
    if (!subGuard.isClean) {
      errors.push(`Co-Broker #${idx + 2} (${ab.name}): ${subGuard.warnings.join(' · ')}`);
    }
    const subIfsc = validateIfscOptional(ab.bankIfsc);
    if (!subIfsc.valid && subIfsc.error) {
      errors.push(`Co-Broker #${idx + 2} (${ab.name}): ${subIfsc.error}`);
    }
  });

  const fyPool = params.activeFy
    ? params.existingParties.filter((p) => matchesMasterFinancialYear(p.financialYear, params.activeFy!))
    : params.existingParties;
  const brokersPool = fyPool.filter((p) => p.partyType === 'Broker');
  const candKey = normalizePartyMatchKey(name);

  let duplicateRecord: Party | undefined;
  for (const existing of brokersPool) {
    if (params.excludeId && existing.id === params.excludeId) continue;
    if (normalizePartyMatchKey(existing.name) === candKey) {
      duplicateRecord = existing;
      errors.push(`Duplicate Broker "${existing.name}" already exists in BROKER.DBF.`);
      break;
    }
    if (contactGuard.normalizedPan && existing.pan && existing.pan.trim().toUpperCase() === contactGuard.normalizedPan) {
      duplicateRecord = existing;
      errors.push(`Duplicate Broker PAN "${contactGuard.normalizedPan}" already registered under "${existing.name}".`);
      break;
    }
    if (contactGuard.normalizedGstin && existing.gstin && existing.gstin.trim().toUpperCase() === contactGuard.normalizedGstin) {
      duplicateRecord = existing;
      errors.push(`Duplicate Broker GSTIN "${contactGuard.normalizedGstin}" already registered under "${existing.name}".`);
      break;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      name,
      transportName,
      phone: contactGuard.normalizedPhone,
      address,
      pinCode: pinChk.normalized,
      gstin: contactGuard.normalizedGstin,
      tradeLicenseNo,
      aadhaarNo: aadhaarChk.normalized,
      pan: contactGuard.normalizedPan,
      bankName,
      bankAccountNo,
      bankIfsc: ifscChk.normalized,
      tdsRatePct: Number.isFinite(tds) ? tds : 0,
      openingBalance: Number.isFinite(openingBalance) && openingBalance >= 0 ? openingBalance : 0,
    },
  };
}

export function validateVehicleMasterInput(params: {
  existingVehicles: Array<Pick<Vehicle, 'id' | 'truckNo' | 'ownerName' | 'financialYear'>>;
  excludeId?: string | null;
  activeFy?: string;
  truckNo: string;
  ownerName: string;
  ownerPhone?: string;
  vehicleType?: string;
  vehicleMake?: string;
  bodyType?: string;
  vehicleColor?: string;
  engineNo?: string;
  chassisNo?: string;
}): MasterValidationOutcome<{
  truckNo: string;
  ownerName: string;
  ownerPhone: string;
  vehicleType: string;
  vehicleMake: string;
  bodyType: string;
  vehicleColor: string;
  engineNo: string;
  chassisNo: string;
}> {
  const errors: string[] = [];
  const truckNo = normalizeTruckRegNo(params.truckNo);
  const ownerName = String(params.ownerName || '').trim();
  const vehicleType = String(params.vehicleType || '').trim();
  const vehicleMake = String(params.vehicleMake || '').trim();
  const bodyType = String(params.bodyType || '').trim();
  const vehicleColor = String(params.vehicleColor || '').trim();
  const engineNo = String(params.engineNo || '').trim().toUpperCase();
  const chassisNo = String(params.chassisNo || '').trim().toUpperCase();

  if (!truckNo || truckNo.length < 4 || truckNo.length > 24) {
    errors.push('Truck No must be 4–24 alphanumeric characters (e.g. WB23C6597).');
  }
  if (!ownerName) {
    errors.push('Owner Name is required.');
  }
  checkStrMaxLen(ownerName, 140, 'Owner Name', errors);
  checkStrMaxLen(vehicleType, 80, 'Vehicle Type', errors);
  checkStrMaxLen(vehicleMake, 80, 'Vehicle Make', errors);
  checkStrMaxLen(bodyType, 80, 'Body Type', errors);
  checkStrMaxLen(vehicleColor, 60, 'Vehicle Color', errors);
  checkStrMaxLen(engineNo, 40, 'Engine No', errors);
  checkStrMaxLen(chassisNo, 40, 'Chassis No', errors);

  const phoneGuard = validateAndNormalizeContact({ phone: params.ownerPhone });
  if (!phoneGuard.isClean) errors.push(...phoneGuard.warnings);

  const fyPool = params.activeFy
    ? params.existingVehicles.filter((v) => matchesMasterFinancialYear(v.financialYear, params.activeFy!))
    : params.existingVehicles;

  let duplicateRecord: Pick<Vehicle, 'id' | 'truckNo' | 'ownerName'> | undefined;
  if (truckNo) {
    for (const existing of fyPool) {
      if (params.excludeId && existing.id === params.excludeId) continue;
      if (normalizeTruckRegNo(existing.truckNo) === truckNo) {
        duplicateRecord = existing;
        errors.push(`Duplicate Truck No "${truckNo}" already exists (Owner: ${existing.ownerName}).`);
        break;
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      truckNo,
      ownerName,
      ownerPhone: phoneGuard.normalizedPhone,
      vehicleType,
      vehicleMake,
      bodyType,
      vehicleColor,
      engineNo,
      chassisNo,
    },
  };
}

export function validateDriverMasterInput(params: {
  existingDrivers: Array<Pick<Driver, 'id' | 'name' | 'dlNo' | 'financialYear'>>;
  excludeId?: string | null;
  activeFy?: string;
  name: string;
  fatherName?: string;
  dlNo: string;
  dlExpiry?: string;
  requireDlExpiry?: boolean;
  phone?: string;
  address?: string;
  pinCode?: string;
  country?: string;
  aadhaarNo?: string;
  panNo?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  tdsRatePct?: number;
}): MasterValidationOutcome<{
  name: string;
  fatherName: string;
  dlNo: string;
  dlExpiry: string;
  phone: string;
  address: string;
  pinCode: string;
  aadhaarNo: string;
  panNo: string;
  bankName: string;
  bankAccountNo: string;
  bankIfsc: string;
  tdsRatePct: number;
}> {
  const errors: string[] = [];
  const name = String(params.name || '').trim();
  const fatherName = String(params.fatherName || '').trim();
  const dlNo = normalizeDlNo(params.dlNo);
  const dlExpiry = String(params.dlExpiry || '').trim();
  const address = String(params.address || '').trim();
  const bankName = String(params.bankName || '').trim();
  const bankAccountNo = String(params.bankAccountNo || '').trim();

  if (!name) errors.push('Driver Name is required.');
  checkStrMaxLen(name, 140, 'Driver Name', errors);
  checkStrMaxLen(fatherName, 140, 'Father Name', errors);
  if (!dlNo || dlNo.length < 4 || dlNo.length > 40) {
    errors.push('Driving License (D/L) No must be 4–40 characters.');
  }
  if (params.requireDlExpiry && !dlExpiry) {
    errors.push('D/L Expiry Date is required.');
  }
  checkStrMaxLen(dlExpiry, 20, 'D/L Expiry', errors);
  checkStrMaxLen(address, 300, 'Address', errors);
  checkStrMaxLen(bankName, 120, 'Bank Name', errors);
  checkStrMaxLen(bankAccountNo, 40, 'Bank Account No', errors);

  const contactGuard = validateAndNormalizeContact({
    phone: params.phone,
    pan: params.panNo,
  });
  if (!contactGuard.isClean) errors.push(...contactGuard.warnings);

  const aadhaarChk = validateAadhaarOptional(params.aadhaarNo);
  if (!aadhaarChk.valid && aadhaarChk.error) errors.push(aadhaarChk.error);

  const ifscChk = validateIfscOptional(params.bankIfsc);
  if (!ifscChk.valid && ifscChk.error) errors.push(ifscChk.error);

  const pinChk = validatePinOptional(params.pinCode, params.country);
  if (!pinChk.valid && pinChk.error) errors.push(pinChk.error);

  const tds = Number(params.tdsRatePct ?? 0);
  if (!Number.isFinite(tds) || tds < 0 || tds > 30) {
    errors.push('Driver TDS % must be between 0% and 30%.');
  }

  const fyPool = params.activeFy
    ? params.existingDrivers.filter((d) => matchesMasterFinancialYear(d.financialYear, params.activeFy!))
    : params.existingDrivers;
  const candDlKey = normalizeDlCompareKey(dlNo);

  let duplicateRecord: Pick<Driver, 'id' | 'name' | 'dlNo'> | undefined;
  if (candDlKey) {
    for (const existing of fyPool) {
      if (params.excludeId && existing.id === params.excludeId) continue;
      if (normalizeDlCompareKey(existing.dlNo) === candDlKey) {
        duplicateRecord = existing;
        errors.push(`Duplicate D/L No "${dlNo}" already registered under Driver "${existing.name}".`);
        break;
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      name,
      fatherName,
      dlNo,
      dlExpiry,
      phone: contactGuard.normalizedPhone,
      address,
      pinCode: pinChk.normalized,
      aadhaarNo: aadhaarChk.normalized,
      panNo: contactGuard.normalizedPan,
      bankName,
      bankAccountNo,
      bankIfsc: ifscChk.normalized,
      tdsRatePct: Number.isFinite(tds) ? tds : 0,
    },
  };
}

export function validateLogisticsPartyInput(params: {
  existingParties: LogisticsParty[];
  name: string;
  transportName?: string;
  partyType: LogisticsParty['partyType'];
  gstin?: string;
  pan?: string;
  aadhaarNo?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  pinCode?: string;
  country?: string;
}): MasterValidationOutcome<{
  name: string;
  transportName: string;
  gstin: string;
  pan: string;
  aadhaarNo: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  pinCode: string;
}> {
  const errors: string[] = [];
  const name = String(params.name || '').trim();
  const transportName = String(params.transportName || '').trim();
  const address = String(params.address || '').trim();
  const city = String(params.city || '').trim();

  if (!name) errors.push('Party Name is required.');
  checkStrMaxLen(name, 180, 'Party Name', errors);
  checkStrMaxLen(transportName, 180, 'Transport Name', errors);
  checkStrMaxLen(address, 400, 'Address', errors);
  checkStrMaxLen(city, 100, 'City', errors);

  const contactGuard = validateAndNormalizeContact({
    phone: params.phone,
    email: params.email,
    gstin: params.gstin,
    pan: params.pan,
  });
  if (!contactGuard.isClean) errors.push(...contactGuard.warnings);

  const aadhaarChk = validateAadhaarOptional(params.aadhaarNo);
  if (!aadhaarChk.valid && aadhaarChk.error) errors.push(aadhaarChk.error);

  const pinChk = validatePinOptional(params.pinCode, params.country);
  if (!pinChk.valid && pinChk.error) errors.push(pinChk.error);

  const candKey = normalizePartyMatchKey(name);
  let duplicateRecord: LogisticsParty | undefined;
  for (const existing of params.existingParties) {
    if (
      existing.partyType === params.partyType &&
      normalizePartyMatchKey(existing.name) === candKey
    ) {
      duplicateRecord = existing;
      errors.push(`Duplicate Logistics Party "${existing.name}" (${existing.partyType}) already exists.`);
      break;
    }
    if (
      existing.partyType === params.partyType &&
      contactGuard.normalizedGstin &&
      existing.gstin &&
      existing.gstin.trim().toUpperCase() === contactGuard.normalizedGstin
    ) {
      duplicateRecord = existing;
      errors.push(`Duplicate GSTIN "${contactGuard.normalizedGstin}" already saved under "${existing.name}".`);
      break;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    duplicateRecord,
    normalized: {
      name,
      transportName,
      gstin: contactGuard.normalizedGstin,
      pan: contactGuard.normalizedPan || (contactGuard.normalizedGstin.length >= 12 ? contactGuard.normalizedGstin.slice(2, 12) : ''),
      aadhaarNo: aadhaarChk.normalized,
      phone: contactGuard.normalizedPhone,
      email: contactGuard.normalizedEmail,
      address,
      city,
      pinCode: pinChk.normalized,
    },
  };
}

export function validateLogisticsVehicleInput(params: {
  existingVehicles: LogisticsVehicle[];
  truckNo: string;
  ownerName: string;
  ownerPhone?: string;
  vehicleType?: string;
  vehicleMake?: string;
  bodyType?: string;
  vehicleColor?: string;
  engineNo?: string;
  chassisNo?: string;
}) {
  return validateVehicleMasterInput({
    existingVehicles: params.existingVehicles,
    truckNo: params.truckNo,
    ownerName: params.ownerName,
    ownerPhone: params.ownerPhone,
    vehicleType: params.vehicleType,
    vehicleMake: params.vehicleMake,
    bodyType: params.bodyType,
    vehicleColor: params.vehicleColor,
    engineNo: params.engineNo,
    chassisNo: params.chassisNo,
  });
}

export function validateLogisticsDriverInput(params: {
  existingDrivers: LogisticsDriver[];
  name: string;
  fatherName?: string;
  dlNo: string;
  dlExpiry?: string;
  phone?: string;
  address?: string;
  pinCode?: string;
  country?: string;
  aadhaarNo?: string;
  panNo?: string;
}) {
  return validateDriverMasterInput({
    existingDrivers: params.existingDrivers,
    name: params.name,
    fatherName: params.fatherName,
    dlNo: params.dlNo,
    dlExpiry: params.dlExpiry,
    requireDlExpiry: true,
    phone: params.phone,
    address: params.address,
    pinCode: params.pinCode,
    country: params.country,
    aadhaarNo: params.aadhaarNo,
    panNo: params.panNo,
  });
}

export function validateCompanyBankAccountsAndBranches(params: {
  pan?: string;
  ifsc?: string;
  bankAccounts?: CompanyBankAccount[];
  branches?: CompanyBranchOffice[];
}): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const panGuard = validateAndNormalizeContact({ pan: params.pan });
  if (!panGuard.isClean) errors.push(...panGuard.warnings);
  const primaryIfsc = validateIfscOptional(params.ifsc);
  if (!primaryIfsc.valid && primaryIfsc.error) errors.push(`Primary Bank ${primaryIfsc.error}`);

  const seenAc = new Map<string, string>();
  (params.bankAccounts || []).forEach((b, idx) => {
    const label = b.accountName?.trim() || `Bank Account #${idx + 1}`;
    const bIfsc = validateIfscOptional(b.ifsc);
    if (!bIfsc.valid && bIfsc.error) {
      errors.push(`${label}: ${bIfsc.error}`);
    }
    const cleanAc = String(b.accountNo || '').trim().replace(/\s+/g, '');
    if (cleanAc) {
      const prev = seenAc.get(cleanAc);
      if (prev) {
        errors.push(`Duplicate Bank Account No "${cleanAc}" configured in both "${prev}" and "${label}".`);
      } else {
        seenAc.set(cleanAc, label);
      }
    }
  });

  const seenBranches = new Map<string, string>();
  (params.branches || []).forEach((br, idx) => {
    const code = String(br.branchCode || '').trim().toUpperCase();
    const label = br.branchName?.trim() || `Branch #${idx + 1}`;
    if (code) {
      const prev = seenBranches.get(code);
      if (prev) {
        errors.push(`Duplicate Branch Code "${code}" used in "${prev}" and "${label}".`);
      } else {
        seenBranches.set(code, label);
      }
    }
  });

  return { valid: errors.length === 0, errors };
}

export function countMasterEntityReferences(params: {
  kind: 'party' | 'owner' | 'broker' | 'vehicle' | 'driver';
  name: string;
  truckNo?: string;
  dlNo?: string;
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  vehicles: Vehicle[];
}): { total: number; parts: string[]; summaryText: string } {
  const nameKey = normalizePartyMatchKey(params.name);
  const truckKey = normalizeTruckRegNo(params.truckNo);
  const dlKey = normalizeDlCompareKey(params.dlNo);
  const parts: string[] = [];
  let total = 0;

  if (params.kind === 'party') {
    const cnCount = params.consignments.filter(
      (c) =>
        normalizePartyMatchKey(c.consignorName) === nameKey ||
        normalizePartyMatchKey(c.consigneeName) === nameKey ||
        normalizePartyMatchKey(c.billingPartyName) === nameKey
    ).length;
    const invCount = params.invoices.filter((i) => normalizePartyMatchKey(i.partyName) === nameKey).length;
    const txCount = params.transactions.filter((t) => normalizePartyMatchKey(t.partyName) === nameKey).length;
    if (cnCount > 0) parts.push(`${cnCount} Consignment(s)`);
    if (invCount > 0) parts.push(`${invCount} Invoice(s)`);
    if (txCount > 0) parts.push(`${txCount} Transaction(s)`);
    total = cnCount + invCount + txCount;
  } else if (params.kind === 'owner') {
    const vehCount = params.vehicles.filter((v) => normalizePartyMatchKey(v.ownerName) === nameKey).length;
    const lhCount = params.lorryHires.filter((l) => normalizePartyMatchKey(l.ownerName) === nameKey).length;
    const cnCount = params.consignments.filter((c) => normalizePartyMatchKey(c.ownerName) === nameKey).length;
    const txCount = params.transactions.filter((t) => normalizePartyMatchKey(t.partyName) === nameKey).length;
    if (vehCount > 0) parts.push(`${vehCount} Vehicle(s)`);
    if (lhCount > 0) parts.push(`${lhCount} Lorry Hire(s)`);
    if (cnCount > 0) parts.push(`${cnCount} Consignment(s)`);
    if (txCount > 0) parts.push(`${txCount} Transaction(s)`);
    total = vehCount + lhCount + cnCount + txCount;
  } else if (params.kind === 'broker') {
    const lhCount = params.lorryHires.filter((l) => normalizePartyMatchKey(l.brokerName) === nameKey).length;
    const cnCount = params.consignments.filter((c) => normalizePartyMatchKey(c.brokerName) === nameKey).length;
    const txCount = params.transactions.filter((t) => normalizePartyMatchKey(t.partyName) === nameKey).length;
    if (lhCount > 0) parts.push(`${lhCount} Lorry Hire(s)`);
    if (cnCount > 0) parts.push(`${cnCount} Consignment(s)`);
    if (txCount > 0) parts.push(`${txCount} Transaction(s)`);
    total = lhCount + cnCount + txCount;
  } else if (params.kind === 'vehicle') {
    const cnCount = params.consignments.filter((c) => normalizeTruckRegNo(c.truckNo) === truckKey).length;
    const lhCount = params.lorryHires.filter((l) => normalizeTruckRegNo(l.truckNo) === truckKey).length;
    if (cnCount > 0) parts.push(`${cnCount} Consignment(s)`);
    if (lhCount > 0) parts.push(`${lhCount} Lorry Hire(s)`);
    total = cnCount + lhCount;
  } else if (params.kind === 'driver') {
    const cnCount = params.consignments.filter(
      (c) =>
        normalizePartyMatchKey(c.driverName) === nameKey ||
        (dlKey && normalizeDlCompareKey(c.driverDlNo) === dlKey)
    ).length;
    const lhCount = params.lorryHires.filter(
      (l) =>
        normalizePartyMatchKey(l.driverName) === nameKey ||
        (dlKey && normalizeDlCompareKey(l.driverDlNo) === dlKey)
    ).length;
    if (cnCount > 0) parts.push(`${cnCount} Consignment(s)`);
    if (lhCount > 0) parts.push(`${lhCount} Lorry Hire(s)`);
    total = cnCount + lhCount;
  }

  return {
    total,
    parts,
    summaryText:
      total > 0
        ? `Warning: Linked to ${parts.join(', ')}. Deleting removes the master entry only (existing records keep their text reference).`
        : '',
  };
}
