import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';
import { formatDateDDMMYYYY, todayISO } from './formatters';
import { Invoice } from '../types/erp';

if (typeof window !== 'undefined' && typeof pdfWorkerUrl === 'string' && pdfWorkerUrl) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export interface BillReceivedOcrExtraction {
  billReceivedDate: string;
  stampText: string;
  detectedBillNo: string;
  rawText: string;
  confidenceNote: string;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function toIsoDate(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function extractDatesFromOcrLine(line: string): string[] {
  const results: string[] = [];
  const text = String(line || '');

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatches = text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g);
  for (const m of isoMatches) {
    const iso = toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) results.push(iso);
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YY
  const dmyMatches = text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g);
  for (const m of dmyMatches) {
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? 2000 + rawYear : rawYear;
    const iso = toIsoDate(year, Number(m[2]), Number(m[1]));
    if (iso) results.push(iso);
  }

  // DD MMM YYYY (e.g. 14 Mar 2026 / 14-Mar-26)
  const monMatches = text.matchAll(
    /\b(\d{1,2})[\s,-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s,-]+(\d{2,4})\b/gi
  );
  for (const m of monMatches) {
    const monthStr = MONTH_MAP[m[2].toLowerCase()];
    if (!monthStr) continue;
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? 2000 + rawYear : rawYear;
    const iso = toIsoDate(year, Number(monthStr), Number(m[1]));
    if (iso) results.push(iso);
  }

  return results;
}

export async function fileToPreviewImageDataUrl(file: File): Promise<string> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const page = await pdfDoc.getPage(1);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to initialize canvas for PDF rendering.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Compresses any receipt/POD image to crystal-clear lightweight JPEG (default <= 220 KB)
 * so stamps, signatures & handwritten received dates stay sharp while fitting Firestore (<450 KB).
 */
export async function compressBillReceivedDataUrl(
  inputDataUrl: string,
  maxDimension = 1500,
  targetMaxBytes = 210_000
): Promise<{ dataUrl: string; sizeKB: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unable to load image for optimization.'));
    el.src = inputDataUrl;
  });

  let width = img.naturalWidth || img.width || 1200;
  let height = img.naturalHeight || img.height || 1600;
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  let quality = 0.84;
  let outUrl = canvas.toDataURL('image/jpeg', quality);
  while (outUrl.length > targetMaxBytes && quality > 0.42) {
    quality -= 0.08;
    outUrl = canvas.toDataURL('image/jpeg', quality);
  }

  if (outUrl.length > 360_000) {
    const downCanvas = document.createElement('canvas');
    downCanvas.width = Math.max(1, Math.round(width * 0.72));
    downCanvas.height = Math.max(1, Math.round(height * 0.72));
    const dCtx = downCanvas.getContext('2d');
    if (dCtx) {
      dCtx.fillStyle = '#ffffff';
      dCtx.fillRect(0, 0, downCanvas.width, downCanvas.height);
      dCtx.drawImage(canvas, 0, 0, downCanvas.width, downCanvas.height);
      outUrl = downCanvas.toDataURL('image/jpeg', 0.65);
    }
  }

  const approxBytes = Math.round((outUrl.length * 3) / 4);
  return {
    dataUrl: outUrl,
    sizeKB: Math.max(1, Math.round(approxBytes / 1024)),
  };
}

export async function runBillReceivedStampOcr(
  imageDataUrl: string,
  expectedInvoiceNo?: string
): Promise<BillReceivedOcrExtraction> {
  const worker = await createWorker('eng');
  try {
    const result = await worker.recognize(imageDataUrl);
    const rawText = String(result?.data?.text || '');
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const priorityKeywords = /(?:recd|rec['’]?d|received|ack(?:nowledged)?|stamped|stamp|submission|submitted|gate\s*entry|inward|date|dt\.?)/i;
    const stampKeywords = /(?:recd|rec['’]?d|received|verified|accounts|security|gate|store|approved|stamp|seal|for\s+[a-z0-9 &.,-]{3,})/i;

    let detectedReceivedDate = '';
    const allDates: string[] = [];

    for (const line of lines) {
      const dates = extractDatesFromOcrLine(line);
      if (dates.length > 0) {
        allDates.push(...dates);
        if (priorityKeywords.test(line) && !detectedReceivedDate) {
          detectedReceivedDate = dates[dates.length - 1];
        }
      }
    }

    if (!detectedReceivedDate && allDates.length > 0) {
      // Often the stamped received date is the latest valid date near bottom or stamp
      detectedReceivedDate = [...allDates].sort().slice(-1)[0];
    }

    const stampLines = lines.filter((l) => stampKeywords.test(l)).slice(0, 3);
    const stampText = stampLines.join(' | ').slice(0, 220);

    let detectedBillNo = '';
    if (expectedInvoiceNo) {
      const escaped = expectedInvoiceNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(escaped, 'i').test(rawText)) {
        detectedBillNo = expectedInvoiceNo;
      }
    }
    if (!detectedBillNo) {
      const invMatch = rawText.match(/\b(?:INV|BILL|DRC|KOL|TN|DN|CN)[/-][A-Z0-9/-]{2,20}\b/i);
      if (invMatch) detectedBillNo = invMatch[0].toUpperCase();
    }

    const confidenceNote = detectedReceivedDate
      ? `Detected Received Date: ${formatDateDDMMYYYY(detectedReceivedDate)}${stampText ? ' · Stamp text extracted' : ''}`
      : 'No clear stamp date found — please confirm or enter Received Date manually.';

    return {
      billReceivedDate: detectedReceivedDate || todayISO(),
      stampText,
      detectedBillNo,
      rawText,
      confidenceNote,
    };
  } finally {
    await worker.terminate();
  }
}

export function addDaysToIso(isoDate: string, days: number): string {
  const clean = String(isoDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + (Number(days) || 0));
  return dt.toISOString().slice(0, 10);
}

export function diffDaysBetweenIso(fromIso: string, toIso: string): number {
  const a = String(fromIso || '').slice(0, 10);
  const b = String(toIso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return 0;
  const t1 = Date.parse(`${a}T00:00:00Z`);
  const t2 = Date.parse(`${b}T00:00:00Z`);
  return Math.round((t2 - t1) / 86_400_000);
}

export interface BillAcknowledgementMetrics {
  isReceivedSigned: boolean;
  receivedDate: string;
  creditDays: number;
  dueDateFromReceipt: string;
  ageingDaysSinceReceipt: number;
  ageingDaysSinceBill: number;
  overdueDays: number;
  pendingBalance: number;
  isPaid: boolean;
}

export function computeBillAcknowledgementMetrics(
  inv: Invoice,
  referenceToday = todayISO()
): BillAcknowledgementMetrics {
  const extraRec = (inv.extra_data || {}) as Record<string, unknown>;
  const receivedDate = String(
    inv.billReceivedDate || extraRec.billReceivedDate || ''
  ).trim();
  const hasCopyOrStatus =
    inv.billReceivedStatus === 'Received (Signed)' ||
    String(extraRec.billReceivedStatus || '') === 'Received (Signed)' ||
    Boolean(inv.billReceivedImageDataUrl || extraRec.billReceivedImageDataUrl) ||
    Boolean(receivedDate);

  const creditDays = Math.max(0, Number(inv.creditDays || 15));
  const dueDateFromReceipt = receivedDate ? addDaysToIso(receivedDate, creditDays) : '';

  const isCreditNote = inv.docKind === 'Credit Note';
  const cashPaid = Math.max(Number(inv.paidAmount || 0), Number(inv.advanceReceived || 0));
  const paidAmt = cashPaid + Number(inv.tdsAmount || 0);
  const grandTotal = Number(inv.grandTotal || 0);
  const pendingBalance = isCreditNote
    ? 0
    : Math.max(0, Math.round((grandTotal - paidAmt) * 100) / 100);
  const isPaid = isCreditNote || inv.status === 'Paid' || pendingBalance <= 1;

  const ageingDaysSinceReceipt = receivedDate
    ? Math.max(0, diffDaysBetweenIso(receivedDate, referenceToday))
    : 0;
  const ageingDaysSinceBill = inv.invoiceDate
    ? Math.max(0, diffDaysBetweenIso(inv.invoiceDate, referenceToday))
    : 0;

  const overdueDays =
    !isPaid && dueDateFromReceipt
      ? Math.max(0, diffDaysBetweenIso(dueDateFromReceipt, referenceToday))
      : 0;

  return {
    isReceivedSigned: hasCopyOrStatus,
    receivedDate,
    creditDays,
    dueDateFromReceipt,
    ageingDaysSinceReceipt,
    ageingDaysSinceBill,
    overdueDays,
    pendingBalance,
    isPaid,
  };
}
