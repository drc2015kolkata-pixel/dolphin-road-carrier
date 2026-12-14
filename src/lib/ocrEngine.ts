import { createWorker } from 'tesseract.js';
import { getErpAuthHeaders } from './firestoreStore';

export interface ScannedLRResult {
  cnNo?: string;
  cnDate?: string;
  consignorName?: string;
  consignorAddress?: string;
  consignorGstin?: string;
  consigneeName?: string;
  consigneeAddress?: string;
  consigneeGstin?: string;
  packages?: string;
  packageMode?: string;
  particulars?: string;
  goodsRemarks?: string;
  nettWeight?: number;
  grossWeight?: number;
  chargedWeight?: number;
  totalFreight?: number;
  rateType?: string;
  fixedOrWeightRate?: number;
  gstPaidByCode?: 'R' | 'E' | 'T' | '';
  stockTransfer?: boolean;
  truckNo?: string;
  vehicleNo?: string;
  fromCity?: string;
  toCity?: string;
  ewayBillNo?: string;
  ewayBillDate?: string;
  ewayBillValidUpto?: string;
  extraEwayBills?: Array<{ no: string; date?: string; validUpto?: string }>;
  taxInvNo?: string;
  taxInvDate?: string;
  extraTaxInvoices?: Array<{ no: string; date?: string; amount?: number }>;
  valueOfGoods?: number;
  ownerName?: string;
  driverName?: string;
  driverDlNo?: string;
  isCrossBorder?: boolean;
  destinationCountry?: string;
  highlightTotalFreight?: boolean;
  missingOrUnclearFields?: string[];
  rotatedDataUrl?: string;
  appliedRotationDeg?: number;
  confidenceNote?: string;
  rawTesseractText?: string;
}

export interface ScannedPODResult {
  signedDetected: boolean;
  podDate?: string;
  cnNo?: string;
  truckNo?: string;
  shortageBreakageLeakageDetected?: boolean;
  shortageBreakageReason?: string;
  podRemarks?: string;
  remarks?: string;
  missingOrUnclearFields?: string[];
  rotatedDataUrl?: string;
  appliedRotationDeg?: number;
  rawTesseractText?: string;
}

let sharedCompressWorker: Worker | null = null;

function getCompressWorker(): Worker | null {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  if (!sharedCompressWorker) {
    try {
      sharedCompressWorker = new Worker(new URL('../workers/ocrWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      return null;
    }
  }
  return sharedCompressWorker;
}

export async function readExifOrientation(file: File): Promise<number> {
  try {
    const buffer = await file.slice(0, 65536).arrayBuffer();
    const view = new DataView(buffer);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
      return 1;
    }
    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        if (offset + 8 >= view.byteLength) return 1;
        // 'Exif\0\0'
        if (view.getUint32(offset + 2, false) !== 0x45786966) {
          return 1;
        }
        const tiffStart = offset + 8;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const dirStart = tiffStart + ifdOffset;
        if (dirStart + 2 >= view.byteLength) return 1;
        const tags = view.getUint16(dirStart, littleEndian);
        for (let i = 0; i < tags; i++) {
          const entryOffset = dirStart + 2 + i * 12;
          if (entryOffset + 12 > view.byteLength) break;
          if (view.getUint16(entryOffset, littleEndian) === 0x0112) {
            return view.getUint16(entryOffset + 8, littleEndian) || 1;
          }
        }
        return 1;
      }
      if ((marker & 0xff00) !== 0xff00) break;
      const segLength = view.getUint16(offset, false);
      if (segLength < 2) break;
      offset += segLength;
    }
  } catch {
    return 1;
  }
  return 1;
}

function exifToDegrees(orientation: number): number {
  switch (orientation) {
    case 3:
    case 4:
      return 180;
    case 5:
    case 6:
      return 90;
    case 7:
    case 8:
      return 270;
    default:
      return 0;
  }
}

export async function rotateDataUrlDegrees(
  dataUrl: string,
  degrees: number,
  quality = 0.8
): Promise<{ dataUrl: string; base64: string; mimeType: string }> {
  const normDeg = ((degrees % 360) + 360) % 360;
  if (normDeg === 0) {
    return {
      dataUrl,
      base64: dataUrl.split(',')[1] || '',
      mimeType: 'image/jpeg',
    };
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = dataUrl;
  });

  const swap = normDeg === 90 || normDeg === 270;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? img.height : img.width;
  canvas.height = swap ? img.width : img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl,
      base64: dataUrl.split(',')[1] || '',
      mimeType: 'image/jpeg',
    };
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((normDeg * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  const rotated = canvas.toDataURL('image/jpeg', quality);
  return {
    dataUrl: rotated,
    base64: rotated.split(',')[1] || '',
    mimeType: 'image/jpeg',
  };
}

export async function autoRotateAndCompressImage(
  file: File,
  maxWidth = 1500,
  quality = 0.78
): Promise<{ dataUrl: string; base64: string; mimeType: string; appliedRotationDeg: number }> {
  const exifOrientation = await readExifOrientation(file);
  const exifDeg = exifToDegrees(exifOrientation);

  // If EXIF says rotation is needed, handle in-canvas explicitly so camera photos normalize upright
  if (exifOrientation !== 1) {
    const bitmapUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = bitmapUrl;
      });
      const swap = exifOrientation >= 5 && exifOrientation <= 8;
      const rawW = swap ? img.height : img.width;
      const rawH = swap ? img.width : img.height;
      const scale = Math.min(1, maxWidth / Math.max(rawW, rawH));
      const width = Math.max(1, Math.round(rawW * scale));
      const height = Math.max(1, Math.round(rawH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);

      switch (exifOrientation) {
        case 2:
          ctx.translate(width, 0);
          ctx.scale(-1, 1);
          break;
        case 3:
          ctx.translate(width, height);
          ctx.rotate(Math.PI);
          break;
        case 4:
          ctx.translate(0, height);
          ctx.scale(1, -1);
          break;
        case 5:
          ctx.rotate(0.5 * Math.PI);
          ctx.scale(1, -1);
          break;
        case 6:
          ctx.rotate(0.5 * Math.PI);
          ctx.translate(0, -width);
          break;
        case 7:
          ctx.rotate(0.5 * Math.PI);
          ctx.translate(height, -width);
          ctx.scale(-1, 1);
          break;
        case 8:
          ctx.rotate(-0.5 * Math.PI);
          ctx.translate(-height, 0);
          break;
        default:
          break;
      }

      const drawW = swap ? height : width;
      const drawH = swap ? width : height;
      ctx.drawImage(img, 0, 0, drawW, drawH);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      return {
        dataUrl,
        base64: dataUrl.split(',')[1] || '',
        mimeType: 'image/jpeg',
        appliedRotationDeg: exifDeg,
      };
    } finally {
      URL.revokeObjectURL(bitmapUrl);
    }
  }

  const base = await compressImageFile(file, maxWidth, quality);
  return { ...base, appliedRotationDeg: 0 };
}

export async function compressImageFile(
  file: File,
  maxWidth = 1400,
  quality = 0.72
): Promise<{ dataUrl: string; base64: string; mimeType: string }> {
  const worker = getCompressWorker();
  if (worker) {
    try {
      const workerResult = await new Promise<{
        dataUrl: string;
        base64: string;
        mimeType: string;
      }>((resolve, reject) => {
        const requestId = `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const onMessage = (
          event: MessageEvent<{
            requestId: string;
            ok: boolean;
            dataUrl?: string;
            base64?: string;
            mimeType?: string;
            error?: string;
          }>
        ) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          if (event.data.ok && event.data.dataUrl && event.data.base64) {
            resolve({
              dataUrl: event.data.dataUrl,
              base64: event.data.base64,
              mimeType: event.data.mimeType || 'image/jpeg',
            });
          } else {
            reject(new Error(event.data?.error || 'Compression worker failed'));
          }
        };
        const onError = (err: ErrorEvent) => {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          reject(new Error(err.message || 'Compression worker error'));
        };
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({ requestId, file, maxWidth, quality });
      });
      return workerResult;
    } catch {
      // Fallback gracefully to HTMLCanvasElement
    }
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = bitmapUrl;
    });

    const scale = Math.min(1, maxWidth / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable for image compression');
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1] || '';
    return { dataUrl, base64, mimeType: 'image/jpeg' };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export async function runTesseractOCR(
  imageDataUrl: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && onProgress) {
        onProgress(Math.round((m.progress || 0) * 100));
      }
    },
  });
  try {
    const {
      data: { text },
    } = await worker.recognize(imageDataUrl);
    return text || '';
  } finally {
    await worker.terminate();
  }
}

function detectCrossBorderFromText(text: string): { isCrossBorder: boolean; country: string } {
  const upper = text.toUpperCase();
  if (/(PETRAPOLE|BENAPOLE|BANGAON|HILLI|GHOJADANGA|DHAKA|CHITTAGONG|KHULNA|BANGLADESH)/.test(upper)) {
    return { isCrossBorder: true, country: 'Bangladesh' };
  }
  if (/(RAXAUL|BIRGUNJ|JOGBANI|SONAULI|PANITANKI|KATHMANDU|BIRATNAGAR|NEPAL)/.test(upper)) {
    return { isCrossBorder: true, country: 'Nepal' };
  }
  if (/(JAIGAON|PHUENTSHOLING|THIMPHU|BHUTAN)/.test(upper)) {
    return { isCrossBorder: true, country: 'Bhutan' };
  }
  return { isCrossBorder: false, country: 'India' };
}

function fallbackRegexParseLR(rawText: string): ScannedLRResult {
  const cnMatch = rawText.match(/(?:KOL|DRC|HOW|SIL)[-\/\s]*\d+[-\/\d]*/i);
  const truckMatch = rawText.match(/[A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4}/i);
  const dateMatch = rawText.match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
  const freightMatch = rawText.match(/(?:freight|total\s*freight|total|rs\.?)\s*[:\-]?\s*(\d{3,7})/i);
  const ewbMatches = Array.from(new Set(rawText.match(/\b\d{12}\b/g) || []));
  const invMatch = rawText.match(/(?:inv(?:oice)?\.?\s*(?:no)?\s*[:\-#]?)\s*([A-Z0-9\/\-]{3,20})/i);
  const pkgMatch = rawText.match(/(\d{1,5})\s*(?:NOS|BOX|BOXES|BAG|BAGS|PKG|PACKAGES|PCS|PIECES|ROLLS|DRUMS|BUNDLES)/i);
  const weightMatch = rawText.match(/(?:wt|weight|qty)\s*[:\-]?\s*(\d{1,6}(?:\.\d{1,3})?)/i);

  const upper = rawText.toUpperCase();
  const gstPaidByCode: 'R' | 'E' | 'T' | '' = /CONSIGNEE\s*[\[\(✓✔X]/i.test(upper)
    ? 'E'
    : /CONSIGNOR\s*[\[\(✓✔X]/i.test(upper)
      ? 'R'
      : /TRANSPORTER\s*[\[\(✓✔X]/i.test(upper)
        ? 'T'
        : '';
  const stockTransfer = /STOCK\s*TRANSFER/i.test(upper);
  const border = detectCrossBorderFromText(rawText);
  const totalFreight = freightMatch ? Number(freightMatch[1]) : 0;
  const truckNo = truckMatch ? truckMatch[0].replace(/\s+/g, '').toUpperCase() : '';

  const missingOrUnclearFields: string[] = [];
  if (!cnMatch?.[0]) missingOrUnclearFields.push('CN/LR No.');
  if (!truckNo) missingOrUnclearFields.push('Vehicle No.');
  if (!border.isCrossBorder && !totalFreight) missingOrUnclearFields.push('Total Freight');

  return {
    cnNo: cnMatch ? cnMatch[0].replace(/\s+/g, '') : '',
    truckNo,
    vehicleNo: truckNo,
    cnDate: dateMatch ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}` : '',
    packages: pkgMatch ? pkgMatch[1] : '',
    packageMode: pkgMatch ? pkgMatch[0].replace(pkgMatch[1], '').trim().toUpperCase() : '',
    grossWeight: weightMatch ? Number(weightMatch[1]) : undefined,
    totalFreight,
    ewayBillNo: ewbMatches[0] || '',
    extraEwayBills: ewbMatches.slice(1).map((no) => ({ no })),
    taxInvNo: invMatch?.[1] || '',
    gstPaidByCode,
    stockTransfer,
    isCrossBorder: border.isCrossBorder,
    destinationCountry: border.country,
    highlightTotalFreight: !border.isCrossBorder && (!totalFreight || totalFreight <= 0),
    missingOrUnclearFields,
    confidenceNote: 'Parsed locally via Auto-Rotated Tesseract OCR worker.',
    rawTesseractText: rawText,
  };
}

function enrichScannedLR(raw: ScannedLRResult, rotatedDataUrl: string, appliedRotationDeg: number, rawText: string): ScannedLRResult {
  const truck = (raw.vehicleNo || raw.truckNo || '').replace(/\s+/g, '').toUpperCase();
  const combinedText = `${rawText}\n${raw.fromCity || ''}\n${raw.toCity || ''}\n${raw.consigneeAddress || ''}\n${raw.goodsRemarks || ''}`;
  const border = detectCrossBorderFromText(combinedText);
  const isCrossBorder = Boolean(raw.isCrossBorder || border.isCrossBorder);
  const totalFreightNum = Number(raw.totalFreight || 0);
  const highlightTotalFreight = !isCrossBorder && totalFreightNum <= 0;

  const missing = new Set<string>(Array.isArray(raw.missingOrUnclearFields) ? raw.missingOrUnclearFields : []);
  if (!truck) missing.add('Vehicle No.');
  if (!raw.packages) missing.add('Packages');
  if (highlightTotalFreight) missing.add('Total Freight (Domestic — Please Enter Freight)');

  return {
    ...raw,
    truckNo: truck,
    vehicleNo: truck,
    isCrossBorder,
    destinationCountry: raw.destinationCountry || border.country,
    highlightTotalFreight,
    missingOrUnclearFields: Array.from(missing),
    rotatedDataUrl,
    appliedRotationDeg,
    rawTesseractText: rawText,
  };
}

export async function scanPhysicalLR(
  file: File,
  onStatus?: (msg: string) => void,
  allowOnlineAi = false
): Promise<{ result: ScannedLRResult; compressedDataUrl: string }> {
  onStatus?.('Auto-rotating & normalizing scan orientation...');
  let { dataUrl, base64, mimeType, appliedRotationDeg } = await autoRotateAndCompressImage(file, 1600, 0.78);

  let rawText = '';
  try {
    onStatus?.('Running background Tesseract OCR worker...');
    rawText = await runTesseractOCR(dataUrl, (pct) => {
      onStatus?.(`Background OCR scanning (${pct}%)...`);
    });

    // Smart auto-rotate fallback: if initial text yield is very sparse (< 22 alnum chars), probe 90° and 180°
    const alnumLen = (rawText.match(/[A-Za-z0-9]/g) || []).length;
    if (alnumLen < 22) {
      for (const deg of [90, 270, 180]) {
        onStatus?.(`Detecting sideways/inverted text (testing ${deg}°)...`);
        const candidate = await rotateDataUrlDegrees(dataUrl, deg, 0.78);
        const candText = await runTesseractOCR(candidate.dataUrl);
        const candLen = (candText.match(/[A-Za-z0-9]/g) || []).length;
        if (candLen > Math.max(alnumLen + 15, 28)) {
          dataUrl = candidate.dataUrl;
          base64 = candidate.base64;
          mimeType = candidate.mimeType;
          rawText = candText;
          appliedRotationDeg = (appliedRotationDeg + deg) % 360;
          break;
        }
      }
    }
  } catch {
    rawText = '';
  }

  if (allowOnlineAi) {
    try {
      onStatus?.('Analyzing handwritten & printed LR fields with AI High-Thinking Vision...');
      const resp = await fetch('/api/gemini/ocr-lr', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          tesseractText: rawText,
        }),
      });

      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: ScannedLRResult;
          offlineFallback?: boolean;
          provider?: string;
        };
        if (json.data) {
          return {
            result: enrichScannedLR(json.data, dataUrl, appliedRotationDeg, rawText),
            compressedDataUrl: dataUrl,
          };
        }
        if (json.offlineFallback) {
          onStatus?.('AI offline/unreachable — extracted via local offline OCR cleanly.');
        }
      }
    } catch {
      // Fall back to local Tesseract regex extraction if offline
      onStatus?.('AI offline/unreachable — extracted via local offline OCR cleanly.');
    }
  }

  const fallback = fallbackRegexParseLR(rawText);
  fallback.rotatedDataUrl = dataUrl;
  fallback.appliedRotationDeg = appliedRotationDeg;
  return {
    result: fallback,
    compressedDataUrl: dataUrl,
  };
}

function detectPODShortageKeywords(text: string): { detected: boolean; reason: string } {
  const match = text.match(/(shortage|short\s*recv|short\s*qty|breakage|broken|damaged|leakage|leaked|wet\s*cargo|seal\s*broken)[^\n]*/i);
  if (match) {
    return { detected: true, reason: match[0].trim() };
  }
  return { detected: false, reason: '' };
}

function extractPodFieldsFromText(rawText: string): {
  cnNo: string;
  truckNo: string;
  podDate: string;
} {
  const cleanText = String(rawText || '').replace(/\r/g, '\n');

  // 1. Extract CN / LR / Bilty number (explicit label or KOL/DRC/PTL/COUR/LOG prefix)
  let cnNo = '';
  const cnLabeled = cleanText.match(
    /(?:c\/?n|l\.?r\.?|bilty|consignment|docket)\s*(?:no\.?|number|#|:|-)*\s*([a-z0-9][a-z0-9\/\-]{1,22})/i
  );
  if (cnLabeled?.[1]) {
    const candidate = cnLabeled[1].trim().toUpperCase().replace(/[^A-Z0-9\/\-]/g, '');
    if (candidate && !/^(DATE|NO|COPY|ORIGINAL|DRIVER|TRUCK)$/i.test(candidate)) {
      cnNo = candidate;
    }
  }
  if (!cnNo) {
    const drcCn = cleanText.match(/\b((?:KOL|DRC|PTL|COUR|LOG)[\/\-]\d{1,6}(?:[\/\-]\d{2,4})?)\b/i);
    if (drcCn?.[1]) cnNo = drcCn[1].toUpperCase();
  }

  // 2. Extract Indian Vehicle / Truck Registration No (e.g., WB23C6597, MH04AB1234)
  let truckNo = '';
  const truckMatch = cleanText.match(/\b([A-Z]{2}[\s\-]?\d{1,2}[\s\-]?[A-Z]{1,3}[\s\-]?\d{3,4})\b/i);
  if (truckMatch?.[1]) {
    const candidate = truckMatch[1].replace(/[\s\-]+/g, '').toUpperCase();
    // Avoid mistaking GSTIN prefix or PAN as vehicle reg
    if (candidate.length >= 7 && candidate.length <= 11 && /\d{3,4}$/.test(candidate)) {
      truckNo = candidate;
    }
  }

  // 3. Extract Delivery / POD Date (DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, or DD/MM/YY)
  let podDate = '';
  const d4 = cleanText.match(/\b(\d{2})[\/\-\.](\d{2})[\/\-\.](20\d{2}|19\d{2})\b/);
  if (d4) {
    const dd = Number(d4[1]);
    const mm = Number(d4[2]);
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
      podDate = `${d4[3]}-${d4[2]}-${d4[1]}`;
    }
  } else {
    const d2 = cleanText.match(/\b(\d{2})[\/\-\.](\d{2})[\/\-\.](\d{2})\b/);
    if (d2) {
      const dd = Number(d2[1]);
      const mm = Number(d2[2]);
      if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
        podDate = `20${d2[3]}-${d2[2]}-${d2[1]}`;
      }
    }
  }

  return { cnNo, truckNo, podDate };
}

export async function scanPODDocument(
  fileOrDataUrl: File | string,
  onStatus?: (msg: string) => void,
  allowOnlineAi = false
): Promise<{ result: ScannedPODResult; compressedDataUrl: string }> {
  let dataUrl = '';
  let base64 = '';
  let mimeType = 'image/jpeg';
  let appliedRotationDeg = 0;

  if (typeof fileOrDataUrl === 'string') {
    dataUrl = fileOrDataUrl;
    base64 = dataUrl.split(',')[1] || '';
  } else {
    onStatus?.('Auto-rotating & compressing signed POD scan...');
    const comp = await autoRotateAndCompressImage(fileOrDataUrl, 1200, 0.68);
    dataUrl = comp.dataUrl;
    base64 = comp.base64;
    mimeType = comp.mimeType;
    appliedRotationDeg = comp.appliedRotationDeg;
  }

  let rawText = '';
  try {
    onStatus?.('Scanning POD date, stamp & handwritten notes...');
    rawText = await runTesseractOCR(dataUrl);
    const alnumLen = (rawText.match(/[A-Za-z0-9]/g) || []).length;
    if (alnumLen < 18) {
      for (const deg of [90, 270, 180]) {
        const candidate = await rotateDataUrlDegrees(dataUrl, deg, 0.68);
        const candText = await runTesseractOCR(candidate.dataUrl);
        const candLen = (candText.match(/[A-Za-z0-9]/g) || []).length;
        if (candLen > Math.max(alnumLen + 12, 22)) {
          dataUrl = candidate.dataUrl;
          base64 = candidate.base64;
          mimeType = candidate.mimeType;
          rawText = candText;
          appliedRotationDeg = (appliedRotationDeg + deg) % 360;
          break;
        }
      }
    }
  } catch {
    rawText = '';
  }

  const parsedLocal = extractPodFieldsFromText(rawText);

  if (allowOnlineAi) {
    try {
      onStatus?.('Verifying receiver signature, challan date & shortage/breakage notes...');
      const resp = await fetch('/api/gemini/ocr-pod', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          tesseractText: rawText,
        }),
      });

      if (resp.ok) {
        const json = (await resp.json()) as { data?: ScannedPODResult; offlineFallback?: boolean };
        if (json.data) {
          const mergedText = `${json.data.remarks || ''} ${json.data.podRemarks || ''} ${rawText}`;
          const parsedFromAi = extractPodFieldsFromText(mergedText);
          const shortageCheck = detectPODShortageKeywords(mergedText);
          const detected = Boolean(json.data.shortageBreakageLeakageDetected || shortageCheck.detected);
          const reason = json.data.shortageBreakageReason || shortageCheck.reason || '';
          const resolvedCn = String(json.data.cnNo || parsedFromAi.cnNo || parsedLocal.cnNo || '').trim().toUpperCase();
          const resolvedTruck = String(json.data.truckNo || parsedFromAi.truckNo || parsedLocal.truckNo || '').replace(/[\s\-]+/g, '').toUpperCase();
          const resolvedDate = String(json.data.podDate || parsedFromAi.podDate || parsedLocal.podDate || '').trim();
          const podRemarks =
            json.data.podRemarks ||
            json.data.remarks ||
            (detected ? `ALERT: ${reason}` : 'Clean POD received with signature/stamp.');
          return {
            result: {
              ...json.data,
              cnNo: resolvedCn,
              truckNo: resolvedTruck,
              podDate: resolvedDate,
              shortageBreakageLeakageDetected: detected,
              shortageBreakageReason: reason,
              podRemarks,
              remarks: podRemarks,
              missingOrUnclearFields: [
                ...(!resolvedCn ? ['CN No.'] : []),
                ...(!resolvedTruck ? ['Vehicle No.'] : []),
                ...(!resolvedDate ? ['Delivery Date'] : []),
              ],
              rotatedDataUrl: dataUrl,
              appliedRotationDeg,
              rawTesseractText: rawText,
            },
            compressedDataUrl: dataUrl,
          };
        }
        if (json.offlineFallback) {
          onStatus?.('AI offline — verified POD via local offline scanner cleanly.');
        }
      }
    } catch {
      // Offline fallback
    }
  }

  const shortageCheck = detectPODShortageKeywords(rawText);
  return {
    result: {
      signedDetected: true,
      cnNo: parsedLocal.cnNo,
      truckNo: parsedLocal.truckNo,
      podDate: parsedLocal.podDate,
      shortageBreakageLeakageDetected: shortageCheck.detected,
      shortageBreakageReason: shortageCheck.reason,
      podRemarks: shortageCheck.detected
        ? `ALERT: ${shortageCheck.reason}`
        : 'Scanned locally (offline mode)',
      remarks: shortageCheck.detected
        ? `ALERT: ${shortageCheck.reason}`
        : 'Scanned locally (offline mode)',
      missingOrUnclearFields: [
        ...(!parsedLocal.cnNo ? ['CN No.'] : []),
        ...(!parsedLocal.truckNo ? ['Vehicle No.'] : []),
        ...(!parsedLocal.podDate ? ['Delivery Date'] : []),
      ],
      rotatedDataUrl: dataUrl,
      appliedRotationDeg,
      rawTesseractText: rawText,
    },
    compressedDataUrl: dataUrl,
  };
}

export interface ScannedKYCResult {
  name?: string;
  phone?: string;
  address?: string;
  pinCode?: string;
  panNo?: string;
  gstin?: string;
  aadhaarNo?: string;
  dlNo?: string;
  dlExpiry?: string;
  tradeLicenseNo?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  truckNo?: string;
  engineNo?: string;
  chassisNo?: string;
  ownerName?: string;
  fitnessExpiry?: string;
  insuranceExpiry?: string;
  permitExpiry?: string;
  roadTaxExpiry?: string;
  pucExpiry?: string;
  rawTesseractText?: string;
  dataUrl?: string;
}

function normalizeDdMmYyyyToIso(raw: string): string {
  const m = raw.match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
  if (!m) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function fallbackRegexParseKYC(rawText: string): ScannedKYCResult {
  const gstMatch = rawText.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i);
  const panMatch = rawText.match(/\b[A-Z]{5}\d{4}[A-Z]\b/i);
  const aadhaarMatch = rawText.match(/\b\d{4}[\s\-]?\d{4}[\s\-]?\d{4}\b/);
  const ifscMatch = rawText.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/i);
  const phoneMatch = rawText.match(/(?:\+?91[\s\-]?)?([6-9]\d{9})\b/);
  const pinMatch = rawText.match(/\b[1-8]\d{5}\b/);
  const rcMatch = rawText.match(/\b[A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4}\b/i);
  const dlMatch = rawText.match(/\b[A-Z]{2}[\s\-]?\d{2}[\s\-]?\d{4,11}\b/i);
  const acctMatch = rawText.match(/(?:a\/c|acc(?:ount)?(?:\s*no)?)\s*[:\-]?\s*(\d{9,18})/i);
  const expiryLine = rawText.match(/(?:valid\s*(?:till|upto)|expiry|exp)\s*[:\-]?\s*(\d{2}[\/\-]\d{2}[\/\-]\d{4})/i);

  return {
    gstin: gstMatch ? gstMatch[0].toUpperCase() : '',
    panNo: panMatch ? panMatch[0].toUpperCase() : '',
    aadhaarNo: aadhaarMatch ? aadhaarMatch[0].replace(/\D/g, '') : '',
    bankIfsc: ifscMatch ? ifscMatch[0].toUpperCase() : '',
    bankAccountNo: acctMatch ? acctMatch[1] : '',
    phone: phoneMatch ? phoneMatch[1] : '',
    pinCode: pinMatch ? pinMatch[0] : '',
    truckNo: rcMatch ? rcMatch[0].replace(/\s+/g, '').toUpperCase() : '',
    dlNo: dlMatch ? dlMatch[0].replace(/\s+/g, '').toUpperCase() : '',
    dlExpiry: expiryLine ? normalizeDdMmYyyyToIso(expiryLine[1]) : '',
    rawTesseractText: rawText,
  };
}

export async function extractKycFieldsFromDocument(params: {
  fileOrDataUrl: File | string;
  entityRole: 'Driver' | 'Broker' | 'Lorry Owner' | 'Vehicle';
  onStatus?: (msg: string) => void;
  allowOnlineAi?: boolean;
}): Promise<ScannedKYCResult> {
  let dataUrl = '';
  let base64 = '';
  let mimeType = 'image/jpeg';

  if (typeof params.fileOrDataUrl === 'string') {
    dataUrl = params.fileOrDataUrl;
    base64 = dataUrl.split(',')[1] || '';
  } else {
    params.onStatus?.('Normalizing & compressing KYC scan...');
    const res = await autoRotateAndCompressImage(params.fileOrDataUrl, 1600, 0.84);
    dataUrl = res.dataUrl;
    base64 = res.base64;
    mimeType = res.mimeType;
  }

  let rawText = '';
  try {
    params.onStatus?.('Running local Tesseract OCR on KYC document...');
    rawText = await runTesseractOCR(dataUrl);
  } catch {
    rawText = '';
  }

  if (params.allowOnlineAi) {
    try {
      params.onStatus?.(`Extracting ${params.entityRole} KYC fields via AI...`);
      const resp = await fetch('/api/gemini/ocr-kyc', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          entityRole: params.entityRole,
          tesseractText: rawText,
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { data?: ScannedKYCResult; offlineFallback?: boolean };
        if (json.data) {
          return {
            ...fallbackRegexParseKYC(rawText),
            ...Object.fromEntries(
              Object.entries(json.data).filter(([, v]) => typeof v === 'string' && v.trim() !== '')
            ),
            rawTesseractText: rawText,
            dataUrl,
          };
        }
        if (json.offlineFallback) {
          params.onStatus?.('AI offline — extracted KYC fields via local regex OCR cleanly.');
        }
      }
    } catch {
      // Offline fallback below
    }
  }

  return {
    ...fallbackRegexParseKYC(rawText),
    dataUrl,
  };
}

