export function roundPaise(value: number | string | undefined | null): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function computeInvoiceExtrasTotal(inv: {
  insuranceCharge?: number;
  collCharge?: number;
  loadingCharge?: number;
  detentionCharges?: number;
  unloadingCharges?: number;
  surchargeAmt?: number;
  stCharges?: number;
  fumigationCharge?: number;
  extraCharge?: number;
}): number {
  return roundPaise(
    Number(inv.insuranceCharge || 0) +
      Number(inv.collCharge || 0) +
      Number(inv.loadingCharge || 0) +
      Number(inv.detentionCharges || 0) +
      Number(inv.unloadingCharges || 0) +
      Number(inv.surchargeAmt || 0) +
      Number(inv.stCharges || 0) +
      Number(inv.fumigationCharge || 0) +
      Number(inv.extraCharge || 0)
  );
}

export function formatINR(value: number | undefined | null, decimals = 2): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return decimals > 0 ? `0.${'0'.repeat(decimals)}` : '0';
  const clean = Math.abs(num) < 0.00001 ? 0 : num;
  return clean.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatINRCompact(value: number | undefined | null): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0';
  const clean = Math.abs(num) < 0.00001 ? 0 : num;
  return clean.toLocaleString('en-IN', {
    maximumFractionDigits: 0,
  });
}

export function formatDateDDMMYYYY(isoDate: string | undefined): string {
  if (!isoDate) return '';
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(isoDate)) return isoDate;
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return isoDate;
}

export function formatDateHyphenDDMMYYYY(isoDate: string | undefined): string {
  const raw = String(isoDate || '').trim();
  if (!raw) {
    return formatDateHyphenDDMMYYYY(todayISO());
  }
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return raw;
  const slashMatch = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (slashMatch) {
    return `${slashMatch[1]}-${slashMatch[2]}-${slashMatch[3]}`;
  }
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;
  }
  return raw.replace(/\//g, '-');
}

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const PRECREATED_FYS = ['FY 2025-26', 'FY 2026-27', 'FY 2027-28'] as const;
export const ALL_FY_VALUE = 'ALL_FY';

export function isAllFinancialYears(fy?: string | null): boolean {
  const s = String(fy || '').trim().toUpperCase();
  return s === ALL_FY_VALUE || s === 'ALL' || s === 'ALL FYS' || s === 'COMBINED' || s === 'FY ALL_FY';
}

export function normalizeFyLabel(raw?: string): string {
  if (!raw) return 'FY 2026-27';
  if (isAllFinancialYears(raw)) return ALL_FY_VALUE;
  const s = String(raw).trim().toUpperCase();
  const fullMatch = s.match(/(\d{4})\s*[-–\/]\s*(\d{2,4})/);
  if (fullMatch) {
    const start = Number(fullMatch[1]);
    const endShort = fullMatch[2].slice(-2);
    return `FY ${start}-${endShort}`;
  }
  const shortMatch = s.match(/(\d{2})\s*[-–\/]\s*(\d{2})/);
  if (shortMatch) {
    return `FY 20${shortMatch[1]}-${shortMatch[2]}`;
  }
  return s.startsWith('FY ') ? s : `FY ${s}`;
}

export function getDynamicFinancialYear(dateStr?: string): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(d.getTime())) return 'FY 2026-27';
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY ${startYear}-${endShort}`;
}

/**
 * Strictly parses dateStr (1990-2100, non-placeholder) and returns 'FY YYYY-YY', or '' when empty/invalid.
 * Prevents undated or malformed legacy dates from silently defaulting into FY 2026-27.
 */
export function tryResolveFinancialYearFromDate(dateStr?: string): string {
  const clean = String(dateStr || '').trim();
  if (!clean || /^(0000|1899|1900)[-\/]/.test(clean) || /^[-–/\s]+$/.test(clean)) return '';
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) return '';
  const yr = d.getFullYear();
  if (yr < 1990 || yr > 2100) return '';
  const month = d.getMonth() + 1;
  const startYear = month >= 4 ? yr : yr - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY ${startYear}-${endShort}`;
}

export function resolveFinancialYearFromDate(dateStr?: string): string {
  return getDynamicFinancialYear(dateStr);
}

/**
 * Resolves a concrete Financial Year string when persisting a record to Firestore/IDB.
 * Never returns 'ALL_FY' — derives the exact FY from dateStr or the current calendar FY.
 */
export function resolveSaveFinancialYear(activeFy: string | undefined, dateStr?: string): string {
  if (isAllFinancialYears(activeFy) || !activeFy) {
    return getDynamicFinancialYear(dateStr);
  }
  return normalizeFyLabel(activeFy);
}

export function getFyShortCode(fy: string): string {
  if (isAllFinancialYears(fy)) return 'ALL FYs';
  const norm = normalizeFyLabel(fy);
  const m = norm.match(/(\d{4})-(\d{2})/);
  if (m) return `${m[1].slice(-2)}-${m[2]}`;
  return '26-27';
}

export function matchesSelectedFinancialYear(
  explicitFy: string | undefined,
  dateStr: string | undefined,
  activeFy: string
): boolean {
  if (isAllFinancialYears(activeFy)) return true;
  const target = normalizeFyLabel(activeFy);
  if (explicitFy && explicitFy.trim()) {
    return normalizeFyLabel(explicitFy) === target;
  }
  const resolvedFy = tryResolveFinancialYearFromDate(dateStr);
  return Boolean(resolvedFy && resolvedFy === target);
}

export function getCurrentIndianFyShort(dateStr?: string): string {
  return getFyShortCode(getDynamicFinancialYear(dateStr));
}

export function getAvailableFinancialYears(extraFys: Array<string | undefined | null> = []): string[] {
  const currentFy = getDynamicFinancialYear();
  const currentMatch = currentFy.match(/(\d{4})/);
  const currentStart = currentMatch ? Number(currentMatch[1]) : 2026;
  const set = new Set<string>([
    ...PRECREATED_FYS,
    currentFy,
    `FY ${currentStart - 1}-${String(currentStart % 100).padStart(2, '0')}`,
    `FY ${currentStart + 1}-${String((currentStart + 2) % 100).padStart(2, '0')}`,
  ]);
  for (const raw of extraFys) {
    if (raw && String(raw).trim() && !isAllFinancialYears(String(raw))) {
      set.add(normalizeFyLabel(String(raw)));
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/**
 * Keeps legacy/untagged master records (e.g. 237 DBF parties without explicit financialYear)
 * accessible in every FY while cleanly isolating FY-specific masters created per Financial Year.
 */
export function matchesMasterFinancialYear(
  explicitFy: string | undefined | null,
  activeFy: string
): boolean {
  if (isAllFinancialYears(activeFy)) return true;
  if (!explicitFy || !String(explicitFy).trim()) return true;
  return normalizeFyLabel(String(explicitFy)) === normalizeFyLabel(activeFy);
}

export function daysUntilDate(dateStr?: string): number | null {
  if (!dateStr || !String(dateStr).trim()) return null;
  const clean = String(dateStr).trim();
  if (/^(0000|1899|1900)[-\/]/.test(clean) || /^[-–/]+$/.test(clean)) return null;
  const target = new Date(clean);
  if (Number.isNaN(target.getTime())) return null;
  const yr = target.getFullYear();
  if (yr < 1990 || yr > 2100) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

export function daysSinceDate(dateStr?: string): number {
  if (!dateStr) return 0;
  const target = new Date(dateStr);
  if (Number.isNaN(target.getTime())) return 0;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((now.getTime() - target.getTime()) / (1000 * 60 * 60 * 24)));
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n] || '';
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return `${TENS[ten]}${one ? ' ' + ONES[one] : ''}`.trim();
}

function integerToIndianWords(num: number): string {
  if (num === 0) return 'Zero';
  const crore = Math.floor(num / 10000000);
  const lakh = Math.floor((num % 10000000) / 100000);
  const thousand = Math.floor((num % 100000) / 1000);
  const hundred = Math.floor((num % 1000) / 100);
  const rest = num % 100;

  const parts: string[] = [];
  if (crore > 0) parts.push(`${integerToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakhs`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ').trim();
}

export function amountToIndianWords(amount: number): string {
  const raw = Number(amount);
  const safe = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  const totalPaise = Math.round(safe * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;

  let result = `Rupees ${integerToIndianWords(rupees)}`;
  if (paise > 0) {
    result += ` AND ${twoDigitsToWords(paise)} Paise`;
  }
  return `${result} Only`;
}

export function sanitizeFileName(name: string | undefined | null): string {
  return String(name ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

/**
 * Formats strict human-readable PDF names such as "Party Name - LR Number" or "Party Name - Bill Number",
 * preserving clean spaces and hyphens while stripping only OS-forbidden path characters.
 */
export function formatReadablePdfName(
  partyName: string | undefined | null,
  docNo: string | undefined | null,
  fallbackParty = 'Party',
  fallbackDoc = 'Document'
): string {
  const cleanSegment = (raw: string | undefined | null, fallback: string, maxLen: number) => {
    const cleaned = String(raw ?? '')
      .replace(/[\/\\]+/g, '-')
      .replace(/[<>:"|?*\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[-.\s]+|[-.\s]+$/g, '')
      .slice(0, maxLen);
    return cleaned || fallback;
  };
  return `${cleanSegment(partyName, fallbackParty, 70)} - ${cleanSegment(docNo, fallbackDoc, 45)}`;
}

export function makeSafeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '_');
}

export function isLumpSumRateMode(mode?: string): boolean {
  const m = String(mode || '').trim().toLowerCase();
  if (!m) return true;
  if (
    m.includes('fixed') ||
    m.includes('lump') ||
    m.includes('minimum guarantee') ||
    m.includes('trip') ||
    m.includes('container') ||
    m.includes('ftl') ||
    m.includes('trailer') ||
    m.includes('odc')
  ) {
    return true;
  }
  if (
    m.includes('weight') ||
    m.includes('mt') ||
    m.includes('ton') ||
    m.includes('kg') ||
    m.includes('quintal') ||
    m.includes('qtl') ||
    m.includes('pkg') ||
    m.includes('package') ||
    m.includes('box') ||
    m.includes('bag') ||
    m.includes('drum') ||
    m.includes('pcs') ||
    m.includes('piece') ||
    m.includes('nos') ||
    m.includes('number') ||
    m.includes('mtr') ||
    m.includes('meter') ||
    m.includes('inch') ||
    m.includes('cft') ||
    m.includes('cbm') ||
    m.includes('cubic') ||
    m.includes('km')
  ) {
    return false;
  }
  return true;
}

export function computeRateModeAmount(params: {
  rateMode?: string;
  ratePerUnit: number;
  weightMt?: number;
  weightKg?: number;
  packages?: number;
}): number {
  const rate = Number(params.ratePerUnit) || 0;
  if (rate <= 0) return 0;
  const m = String(params.rateMode || '').trim().toLowerCase();
  if (isLumpSumRateMode(m)) {
    return roundPaise(rate);
  }
  const mt = Number(params.weightMt) || 0;
  const kg = Number(params.weightKg) || (mt > 0 ? mt * 1000 : 0);
  const pkgs = Number(params.packages) || 0;

  if (/\bkg\b|kilogram/.test(m)) {
    return kg > 0 ? roundPaise(kg * rate) : roundPaise(rate);
  }
  if (/quintal|\bqtl\b/.test(m)) {
    const qtl = mt > 0 ? mt * 10 : kg > 0 ? kg / 100 : 0;
    return qtl > 0 ? roundPaise(qtl * rate) : roundPaise(rate);
  }
  if (/\bmt\b|\bmetric\s*tons?\b|\btons?\b/.test(m)) {
    return mt > 0 ? roundPaise(mt * rate) : roundPaise(rate);
  }
  if (m.includes('weight')) {
    if (mt > 0) return roundPaise(mt * rate);
    if (kg > 0) return roundPaise(kg * rate);
    return roundPaise(rate);
  }
  if (
    /pkg|package|carton|box|bag|drum|\bpcs\b|piece|\bnos\b|number/.test(m)
  ) {
    return pkgs > 0 ? roundPaise(pkgs * rate) : roundPaise(rate);
  }
  if (m.includes('cft') || m.includes('cbm') || m.includes('cubic') || m.includes('km')) {
    if (mt > 0) return roundPaise(mt * rate);
    if (pkgs > 0) return roundPaise(pkgs * rate);
    return roundPaise(rate);
  }
  if (mt > 0) return roundPaise(mt * rate);
  if (pkgs > 0) return roundPaise(pkgs * rate);
  return roundPaise(rate);
}

export function extractTrailingSerialNumber(docNo?: string | null): number {
  const s = String(docNo || '').trim();
  if (!s) return 0;
  const beforeFy = s.match(/(\d+)(?=\s*\/\s*\d{2}\s*[-–/]\s*\d{2}\s*$)/);
  if (beforeFy) {
    const n = parseInt(beforeFy[1], 10);
    if (Number.isFinite(n) && n < 1000000) return n;
  }
  const allNums = s.match(/\d+/g);
  if (!allNums || allNums.length === 0) return 0;
  for (let i = allNums.length - 1; i >= 0; i -= 1) {
    const n = parseInt(allNums[i], 10);
    if (Number.isFinite(n) && n > 0 && n < 1000000) {
      return n;
    }
  }
  return 0;
}
