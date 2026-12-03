import {
  BillCopyCount,
  BusinessMode,
  CompanySettings,
  ConsignmentNote,
  Declaration194C,
  Invoice,
  LogisticsDocket,
  LogisticsInvoice,
  LogisticsManifest,
  PdfVaultFolder,
  Quotation,
  getLogisticsDivisionFromId,
} from '../types/erp';
import {
  AccountantGstHsnRow,
  AccountantGstRcmRow,
  buildPdfArrayBuffer,
  FoxproStatementSpec,
  PdfAssets,
  PdfOrientation,
  PdfTaskPayload,
} from './pdfBuilders';
import type { TallyLedgerStatement } from './tallyLedgerEngine';
import { savePdfToVault } from './pdfVaultStorage';
import { resolveFinancialYearFromDate } from './formatters';

const DRC_RING_LOGO_URL = '/assets/aistudio/WhatsApp_Image_2026-11-16_at_11.55.22_PM__2__3293db0a.jpeg';
const FALLBACK_LOGO_PNG = '/pwa-192x192.png';
const DRC_STAMP_URL = '/assets/aistudio/WhatsApp_Image_2026-11-16_at_11.55.22_PM__1__bc12d579.jpeg';
const DRC_194C_REF_URL = '/assets/aistudio/WhatsApp_Image_2026-11-16_at_11.55.22_PM_8065282f.jpeg';

let cachedLogoDataUrl: string | undefined;
let cachedDefaultStampDataUrl: string | undefined;
let cachedPanCropDataUrl: string | undefined;
let sharedPdfWorker: Worker | null = null;

async function loadImageToCompressedDataUrl(
  url: string,
  maxWidth: number,
  quality: number,
  cropRect?: { sx: number; sy: number; sw: number; sh: number },
  preferPng = false
): Promise<string | undefined> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });

    const sx = cropRect ? Math.round(img.width * cropRect.sx) : 0;
    const sy = cropRect ? Math.round(img.height * cropRect.sy) : 0;
    const sw = cropRect ? Math.round(img.width * cropRect.sw) : img.width;
    const sh = cropRect ? Math.round(img.height * cropRect.sh) : img.height;

    const scale = Math.min(1, maxWidth / Math.max(sw || maxWidth, sh || maxWidth));
    const dw = Math.max(1, Math.round((sw || maxWidth) * scale));
    const dh = Math.max(1, Math.round((sh || maxWidth) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(img, sx, sy, sw || dw, sh || dh, 0, 0, dw, dh);
    return preferPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality);
  } catch {
    return undefined;
  }
}

function createFallbackTwinDolphinWatermarkDataUrl(): string | undefined {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 520;
    canvas.height = 520;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.globalAlpha = 0.11;
    ctx.strokeStyle = '#1E40AF';
    ctx.fillStyle = '#3B82F6';
    ctx.lineWidth = 4;

    ctx.beginPath();
    ctx.arc(260, 260, 224, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(260, 412);
    ctx.bezierCurveTo(132, 336, 94, 214, 154, 148);
    ctx.bezierCurveTo(192, 108, 242, 128, 258, 174);
    ctx.bezierCurveTo(222, 166, 176, 198, 180, 268);
    ctx.bezierCurveTo(184, 326, 226, 372, 260, 412);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(260, 412);
    ctx.bezierCurveTo(388, 336, 426, 214, 366, 148);
    ctx.bezierCurveTo(328, 108, 278, 128, 262, 174);
    ctx.bezierCurveTo(298, 166, 344, 198, 340, 268);
    ctx.bezierCurveTo(336, 326, 294, 372, 260, 412);
    ctx.closePath();
    ctx.fill();

    ctx.font = '900 54px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1E3A8A';
    ctx.fillText('D.R.C', 260, 278);
    ctx.font = 'bold 19px Arial, sans-serif';
    ctx.fillText('DOLPHIN ROAD CARRIERS', 260, 314);
    ctx.restore();

    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return undefined;
  }
}

let cachedCustomAssetsKey = '';
let cachedCustomAssetsResult: PdfAssets | null = null;
let cachedDefaultWatermarkDataUrl: string | undefined;

async function getAssets(company?: CompanySettings): Promise<PdfAssets> {
  const customKey = [
    company?.logoDataUrl || '',
    company?.customStampDataUrl || '',
    company?.panCardPhotoDataUrl || '',
    company?.watermarkDataUrl || '',
  ].join('||');

  if (cachedCustomAssetsResult && cachedCustomAssetsKey === customKey) {
    return { ...cachedCustomAssetsResult };
  }

  if (!cachedLogoDataUrl) {
    cachedLogoDataUrl =
      (await loadImageToCompressedDataUrl(DRC_RING_LOGO_URL, 640, 0.96)) ||
      (await loadImageToCompressedDataUrl(FALLBACK_LOGO_PNG, 512, 1.0, undefined, true));
  }
  if (!cachedDefaultStampDataUrl) {
    cachedDefaultStampDataUrl = await loadImageToCompressedDataUrl(DRC_STAMP_URL, 560, 0.95);
  }
  if (!cachedPanCropDataUrl) {
    cachedPanCropDataUrl = await loadImageToCompressedDataUrl(
      DRC_194C_REF_URL,
      640,
      0.92,
      {
        sx: 0.11,
        sy: 0.715,
        sw: 0.27,
        sh: 0.085,
      }
    );
  }
  if (!cachedDefaultWatermarkDataUrl) {
    cachedDefaultWatermarkDataUrl = createFallbackTwinDolphinWatermarkDataUrl();
  }

  const [normalizedLogo, normalizedCustom, normalizedPan, normalizedWatermark] = await Promise.all([
    company?.logoDataUrl ? loadImageToCompressedDataUrl(company.logoDataUrl, 640, 0.95) : Promise.resolve(undefined),
    company?.customStampDataUrl ? loadImageToCompressedDataUrl(company.customStampDataUrl, 540, 0.94) : Promise.resolve(undefined),
    company?.panCardPhotoDataUrl ? loadImageToCompressedDataUrl(company.panCardPhotoDataUrl, 640, 0.94) : Promise.resolve(undefined),
    company?.watermarkDataUrl ? loadImageToCompressedDataUrl(company.watermarkDataUrl, 520, 0.85) : Promise.resolve(undefined),
  ]);

  const result: PdfAssets = {
    logoDataUrl: normalizedLogo || cachedLogoDataUrl,
    stampDataUrl: normalizedCustom || cachedDefaultStampDataUrl,
    panCropDataUrl: normalizedPan || cachedPanCropDataUrl,
    watermarkDataUrl: normalizedWatermark || cachedDefaultWatermarkDataUrl,
  };

  cachedCustomAssetsKey = customKey;
  cachedCustomAssetsResult = result;

  return { ...result };
}

export interface PdfShareMeta {
  partyName?: string;
  phone?: string;
  email?: string;
  preferredChannel?: string;
  docNo?: string;
  summaryText?: string;
}

export interface GeneratedPdfResult {
  blob: Blob;
  blobUrl: string;
  fileName: string;
  sizeKB: number;
  title: string;
  orientation: PdfOrientation;
  copyCount?: BillCopyCount;
  shareMeta?: PdfShareMeta;
  rebuildWithOrientation?: (nextOrientation: PdfOrientation) => Promise<GeneratedPdfResult>;
  rebuildWithCopyCount?: (nextCopyCount: BillCopyCount) => Promise<GeneratedPdfResult>;
}

function getPdfWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!sharedPdfWorker) {
    try {
      sharedPdfWorker = new Worker(new URL('../workers/pdfWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      return null;
    }
  }
  return sharedPdfWorker;
}

export interface PdfVaultSaveContext {
  folder: PdfVaultFolder;
  division: BusinessMode;
  docNo?: string;
  partyName?: string;
  truckNo?: string;
  phone?: string;
  email?: string;
  createdDate?: string;
  financialYear?: string;
}

function normalizeDivisionCode(raw?: string, docId?: string): BusinessMode {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'PTL') return 'PTL';
  if (s === 'COURIER') return 'COURIER';
  if (s === 'LOGISTICS') return 'LOGISTICS';
  if (docId) {
    if (docId.startsWith('ptl_')) return 'PTL';
    if (docId.startsWith('cour_')) return 'COURIER';
  }
  return 'FTL';
}

function resolveVaultContextFromTask(task: PdfTaskPayload): PdfVaultSaveContext | null {
  if (task.kind === 'lr3copy') {
    return {
      folder: '1. LR_Copy_PDFs',
      division: normalizeDivisionCode(task.cn.division, task.cn.id),
      docNo: task.cn.cnNo,
      partyName: task.cn.billingPartyName || task.cn.consignorName || task.cn.consigneeName,
      truckNo: task.cn.truckNo,
      createdDate: task.cn.cnDate,
      financialYear: task.cn.financialYear || resolveFinancialYearFromDate(task.cn.cnDate),
    };
  }
  if (task.kind === 'logisticsDocket') {
    return {
      folder: '1. LR_Copy_PDFs',
      division: normalizeDivisionCode(
        task.docket.division || getLogisticsDivisionFromId(task.docket.id),
        task.docket.id
      ),
      docNo: task.docket.docketNo,
      partyName: task.docket.billingPartyName || task.docket.consigneeName || task.docket.consignorName,
      truckNo: task.docket.manifestNo,
      createdDate: task.docket.docketDate,
      financialYear: task.docket.financialYear || resolveFinancialYearFromDate(task.docket.docketDate),
    };
  }
  if (task.kind === 'invoice') {
    return {
      folder: '2. Tax_Invoice_PDFs',
      division: normalizeDivisionCode(task.invoice.division, task.invoice.id),
      docNo: task.invoice.invoiceNo,
      partyName: task.invoice.partyName,
      createdDate: task.invoice.invoiceDate,
      financialYear: task.invoice.financialYear || resolveFinancialYearFromDate(task.invoice.invoiceDate),
    };
  }
  if (task.kind === 'logisticsInvoice') {
    return {
      folder: '2. Tax_Invoice_PDFs',
      division: normalizeDivisionCode(
        task.invoice.division || getLogisticsDivisionFromId(task.invoice.id),
        task.invoice.id
      ),
      docNo: task.invoice.docNo,
      partyName: task.invoice.partyName,
      createdDate: task.invoice.docDate,
      financialYear: task.invoice.financialYear || resolveFinancialYearFromDate(task.invoice.docDate),
    };
  }
  if (task.kind === 'quotation') {
    return {
      folder: '3. Quotation_PDFs',
      division: normalizeDivisionCode(task.quote.division, task.quote.id),
      docNo: task.quote.quotationNo,
      partyName: task.quote.partyName,
      phone: task.quote.partyPhone,
      email: task.quote.partyEmail,
      createdDate: task.quote.quotationDate,
      financialYear: resolveFinancialYearFromDate(task.quote.quotationDate),
    };
  }
  if (task.kind === 'declaration194c') {
    return {
      folder: '4. Declaration_PDFs',
      division: normalizeDivisionCode(task.decl.division, task.decl.id),
      docNo: `194C-${task.decl.financialYear}`,
      partyName: task.decl.partyName,
      createdDate: task.decl.declarationDate,
      financialYear: task.decl.financialYear,
    };
  }
  if (task.kind === 'podScan') {
    return {
      folder: '5. POD_Scans_PDFs',
      division: normalizeDivisionCode(task.division),
      docNo: task.cnNo,
      truckNo: task.truckNo,
      partyName: task.partyName,
      createdDate: task.podDate,
      financialYear: resolveFinancialYearFromDate(task.podDate),
    };
  }
  return null;
}

async function runPdfTask(
  task: PdfTaskPayload,
  vaultOverride?: Partial<PdfVaultSaveContext>
): Promise<GeneratedPdfResult> {
  const worker = getPdfWorker();
  const chosenOrientation: PdfOrientation =
    task.orientation ||
    (task.kind === 'lr3copy' ||
    task.kind === 'tableReport' ||
    task.kind === 'gstRegister' ||
    task.kind === 'foxproStatement' ||
    task.kind === 'logisticsDocket' ||
    task.kind === 'logisticsManifest'
      ? 'l'
      : 'p');
  const chosenCopyCount: BillCopyCount | undefined =
    task.kind === 'invoice'
      ? task.copyCount || task.invoice.copyCount || 1
      : task.kind === 'lr3copy'
        ? task.copyCount || (task.singleCopyOnly === false ? 5 : 1)
        : undefined;

  const attachRebuild = (base: Omit<GeneratedPdfResult, 'rebuildWithOrientation' | 'rebuildWithCopyCount'>): GeneratedPdfResult => ({
    ...base,
    copyCount: chosenCopyCount,
    rebuildWithOrientation: async (nextOrientation: PdfOrientation) => {
      return runPdfTask({
        ...task,
        orientation: nextOrientation,
        assets: { ...task.assets },
      });
    },
    ...(task.kind === 'invoice'
      ? {
          rebuildWithCopyCount: async (nextCopyCount: BillCopyCount) => {
            return runPdfTask({
              ...task,
              copyCount: nextCopyCount,
              assets: { ...task.assets },
            });
          },
        }
      : task.kind === 'lr3copy'
        ? {
            rebuildWithCopyCount: async (nextCopyCount: BillCopyCount) => {
              return runPdfTask({
                ...task,
                copyCount: nextCopyCount,
                singleCopyOnly: nextCopyCount === 1,
                assets: { ...task.assets },
              });
            },
          }
        : {}),
  });

  if (worker) {
    try {
      const result = await new Promise<{ buffer: ArrayBuffer; fileName: string; title: string }>(
        (resolve, reject) => {
          const requestId = `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const onMessage = (
            event: MessageEvent<{
              requestId: string;
              ok: boolean;
              buffer?: ArrayBuffer;
              fileName?: string;
              title?: string;
              error?: string;
            }>
          ) => {
            if (event.data?.requestId !== requestId) return;
            worker.removeEventListener('message', onMessage);
            worker.removeEventListener('error', onError);
            if (event.data.ok && event.data.buffer && event.data.fileName && event.data.title) {
              resolve({
                buffer: event.data.buffer,
                fileName: event.data.fileName,
                title: event.data.title,
              });
            } else {
              reject(new Error(event.data?.error || 'PDF worker error'));
            }
          };
          const onError = (err: ErrorEvent) => {
            worker.removeEventListener('message', onMessage);
            worker.removeEventListener('error', onError);
            reject(new Error(err.message || 'Worker execution failed'));
          };

          worker.addEventListener('message', onMessage);
          worker.addEventListener('error', onError);
          worker.postMessage({ requestId, task });
        }
      );

      const blob = new Blob([result.buffer], { type: 'application/pdf' });
      if (task.kind === 'imagePages' || blob.size <= 350 * 1024) {
        const blobUrl = URL.createObjectURL(blob);
        const sizeKB = Math.max(1, Math.round(blob.size / 1024));
        const baseVault = resolveVaultContextFromTask(task);
        if (baseVault) {
          void savePdfToVault({
            ...baseVault,
            ...vaultOverride,
            fileName: result.fileName,
            blob,
          });
        }
        return attachRebuild({
          blob,
          blobUrl,
          fileName: result.fileName,
          sizeKB,
          title: result.title,
          orientation: chosenOrientation,
        });
      }
    } catch {
      // Fallback to main thread cleanly if worker is blocked
    }
  }

  if (!task.assets.watermarkDataUrl) {
    task.assets.watermarkDataUrl = createFallbackTwinDolphinWatermarkDataUrl();
  }

  const buildBlobFromTask = async (currentTask: PdfTaskPayload) => {
    const out = buildPdfArrayBuffer(currentTask);
    return { ...out, blob: new Blob([out.buffer], { type: 'application/pdf' }) };
  };

  let built = await buildBlobFromTask(task);

  // Universal Low-KB Guarantee: auto-downscale raster branding assets cleanly until PDF <= 350 KB (text remains crisp vector)
  if (task.kind !== 'imagePages' && built.blob.size > 350 * 1024) {
    const assetTiers: Array<{ maxW: number; quality: number; dropWatermark: boolean }> = [
      { maxW: 360, quality: 0.72, dropWatermark: false },
      { maxW: 240, quality: 0.54, dropWatermark: false },
      { maxW: 160, quality: 0.42, dropWatermark: false },
    ];
    for (const tier of assetTiers) {
      if (built.blob.size <= 350 * 1024) break;
      const nextAssets: PdfAssets = {
        logoDataUrl: task.assets.logoDataUrl
          ? (await loadImageToCompressedDataUrl(task.assets.logoDataUrl, tier.maxW, tier.quality)) ||
            task.assets.logoDataUrl
          : undefined,
        stampDataUrl: task.assets.stampDataUrl
          ? (await loadImageToCompressedDataUrl(task.assets.stampDataUrl, tier.maxW, tier.quality)) ||
            task.assets.stampDataUrl
          : undefined,
        panCropDataUrl: task.assets.panCropDataUrl
          ? (await loadImageToCompressedDataUrl(task.assets.panCropDataUrl, tier.maxW, tier.quality)) ||
            task.assets.panCropDataUrl
          : undefined,
        watermarkDataUrl: tier.dropWatermark
          ? undefined
          : task.assets.watermarkDataUrl
          ? (await loadImageToCompressedDataUrl(task.assets.watermarkDataUrl, tier.maxW, tier.quality)) ||
            task.assets.watermarkDataUrl
          : undefined,
      };
      built = await buildBlobFromTask({ ...task, assets: nextAssets });
    }
  }

  const { blob, fileName, title } = built;
  const blobUrl = URL.createObjectURL(blob);
  const sizeKB = Math.max(1, Math.round(blob.size / 1024));
  const baseVault = resolveVaultContextFromTask(task);
  if (baseVault) {
    void savePdfToVault({
      ...baseVault,
      ...vaultOverride,
      fileName,
      blob,
    });
  }
  return attachRebuild({
    blob,
    blobUrl,
    fileName,
    sizeKB,
    title,
    orientation: chosenOrientation,
  });
}

export async function generateInvoicePDF(
  invoice: Invoice,
  company: CompanySettings,
  includeAnnexure = true,
  orientation: PdfOrientation = 'p',
  copyCount?: BillCopyCount,
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'invoice',
    invoice,
    company,
    includeAnnexure,
    orientation,
    copyCount: copyCount || invoice.copyCount || 1,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: invoice.partyName,
      docNo: invoice.invoiceNo,
      summaryText: `Tax Invoice ${invoice.invoiceNo} | Date: ${invoice.invoiceDate}`,
    },
  };
}

export async function generateLR3CopyPDF(
  cn: ConsignmentNote,
  company: CompanySettings,
  orientation: PdfOrientation = 'l',
  shareMeta?: PdfShareMeta,
  singleCopyOnly = true,
  copyCount?: BillCopyCount
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const resolvedCopyCount: BillCopyCount = copyCount || (singleCopyOnly ? 1 : 5);
  const res = await runPdfTask({
    kind: 'lr3copy',
    cn,
    company,
    orientation,
    singleCopyOnly: resolvedCopyCount === 1,
    copyCount: resolvedCopyCount,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: cn.billingPartyName || cn.consignorName,
      docNo: cn.cnNo,
      summaryText: `Consignment Note (LR) ${cn.cnNo} | Date: ${cn.cnDate}`,
    },
  };
}

export async function generateQuotationPDF(
  quote: Quotation,
  company: CompanySettings,
  orientation: PdfOrientation = 'p',
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'quotation',
    quote,
    company,
    orientation,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: quote.partyName,
      phone: quote.partyPhone,
      email: quote.partyEmail,
      docNo: quote.quotationNo,
      summaryText: `Rate Quotation ${quote.quotationNo} | Party: ${quote.partyName}`,
    },
  };
}

export async function generateDeclaration194CPDF(
  decl: Declaration194C,
  company: CompanySettings,
  orientation: PdfOrientation = 'p',
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'declaration194c',
    decl,
    company,
    orientation,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: decl.partyName,
      docNo: `194C-${decl.financialYear}`,
      summaryText: `Section 194C Declaration (${decl.financialYear}) - ${decl.partyName}`,
    },
  };
}

export async function generateTableReportPDF(params: {
  title: string;
  subtitle: string;
  headers: string[];
  rows: string[][];
  company: CompanySettings;
  fileName: string;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);
  return runPdfTask({
    kind: 'tableReport',
    ...params,
    orientation: params.orientation || 'l',
    assets: { ...assets },
  });
}

export async function generateGstRegisterPDF(params: {
  invoices: Invoice[];
  subtitle: string;
  company: CompanySettings;
  fileName?: string;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);
  return runPdfTask({
    kind: 'gstRegister',
    invoices: params.invoices,
    subtitle: params.subtitle,
    company: params.company,
    fileName: params.fileName || `GST_Register_${new Date().toISOString().slice(0, 10)}.pdf`,
    orientation: params.orientation || 'l',
    assets: { ...assets },
  });
}

export async function generateFoxproStatementPDF(
  spec: FoxproStatementSpec,
  company: CompanySettings,
  orientation?: PdfOrientation
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  return runPdfTask({
    kind: 'foxproStatement',
    spec,
    company,
    orientation: orientation || spec.orientation || 'l',
    assets: { ...assets },
  });
}

export async function generateBatchInvoicesPDF(params: {
  invoices: Invoice[];
  periodLabel: string;
  company: CompanySettings;
  includeAnnexure?: boolean;
  orientation?: PdfOrientation;
  copyCount?: BillCopyCount;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);
  return runPdfTask({
    kind: 'batchInvoices',
    invoices: params.invoices,
    periodLabel: params.periodLabel,
    company: params.company,
    includeAnnexure: params.includeAnnexure ?? false,
    orientation: params.orientation || 'p',
    copyCount: params.copyCount || 1,
    assets: { ...assets },
  });
}

export async function generateAccountantGstReportPDF(params: {
  periodLabel: string;
  activeFy: string;
  b2bRows: string[][];
  cdnrRows: string[][];
  hsnRows: AccountantGstHsnRow[];
  rcmRows: AccountantGstRcmRow[];
  totals: { bills: number; taxable: number; igst: number; cgst: number; sgst: number; grand: number };
  company: CompanySettings;
  fileName?: string;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);
  return runPdfTask({
    kind: 'accountantGstReport',
    periodLabel: params.periodLabel,
    activeFy: params.activeFy,
    b2bRows: params.b2bRows,
    cdnrRows: params.cdnrRows,
    hsnRows: params.hsnRows,
    rcmRows: params.rcmRows,
    totals: params.totals,
    company: params.company,
    fileName: params.fileName || `Accountant_GST_Report_${params.periodLabel}.pdf`,
    orientation: params.orientation || 'l',
    assets: { ...assets },
  });
}

export async function generateAppFormatBlueprintPDF(
  company: CompanySettings,
  orientation: PdfOrientation = 'p'
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  return runPdfTask({
    kind: 'appBlueprint',
    company,
    orientation,
    assets: { ...assets },
  });
}

export async function generateLogisticsDocketPDF(
  docket: LogisticsDocket,
  company: CompanySettings,
  orientation: PdfOrientation = 'l',
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'logisticsDocket',
    docket,
    company,
    orientation,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: docket.billingPartyName || docket.consignorName,
      docNo: docket.docketNo,
      summaryText: `Parcel Docket ${docket.docketNo} | ${docket.originBranch} -> ${docket.destBranch}`,
    },
  };
}

export async function generateLogisticsManifestPDF(
  manifest: LogisticsManifest,
  dockets: LogisticsDocket[],
  company: CompanySettings,
  orientation: PdfOrientation = 'l'
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'logisticsManifest',
    manifest,
    dockets,
    company,
    orientation,
    assets: { ...assets },
  });
  return {
    ...res,
    shareMeta: {
      docNo: manifest.manifestNo,
      summaryText: `Line-Haul Manifest ${manifest.manifestNo} | ${manifest.fromBranch} -> ${manifest.toBranch} | Truck: ${manifest.truckNo} | Dockets: ${manifest.docketIds.length}`,
    },
  };
}

export async function generateLogisticsInvoicePDF(
  invoice: LogisticsInvoice,
  company: CompanySettings,
  orientation: PdfOrientation = 'p',
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'logisticsInvoice',
    invoice,
    company,
    orientation,
    assets: { ...assets },
  }, shareMeta);
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: invoice.partyName,
      docNo: invoice.docNo,
      summaryText: `${invoice.docType} ${invoice.docNo} | Party: ${invoice.partyName}`,
    },
  };
}

export async function generatePodScanPDF(params: {
  imageDataUrl: string;
  truckNo: string;
  cnNo?: string;
  podDate: string;
  remarks?: string;
  partyName?: string;
  division?: BusinessMode;
  company: CompanySettings;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);

  // Target crystal-clear Low-KB PDF strictly <= 350 KB (prefer 100 KB - 350 KB band)
  const compressionSteps: Array<[number, number]> = [
    [1280, 0.8],
    [1120, 0.68],
    [960, 0.56],
    [800, 0.46],
    [680, 0.36],
    [560, 0.28],
  ];

  let res: GeneratedPdfResult | null = null;
  for (const [maxW, q] of compressionSteps) {
    const compressedImg =
      (await loadImageToCompressedDataUrl(params.imageDataUrl, maxW, q)) || params.imageDataUrl;
    const attempt = await runPdfTask({
      kind: 'podScan',
      imageDataUrl: compressedImg,
      truckNo: params.truckNo,
      cnNo: params.cnNo,
      podDate: params.podDate,
      remarks: params.remarks,
      partyName: params.partyName,
      division: params.division || 'FTL',
      company: params.company,
      orientation: params.orientation || 'p',
      assets: { ...assets },
    });
    res = attempt;
    if (attempt.blob.size <= 350 * 1024) {
      break;
    }
  }

  const finalRes = res!;
  return {
    ...finalRes,
    shareMeta: {
      partyName: params.partyName,
      docNo: params.cnNo || params.truckNo,
    },
  };
}

export async function generateTallyRoleLedgerPDF(
  statement: TallyLedgerStatement,
  company: CompanySettings,
  orientation: PdfOrientation = 'p',
  shareMeta?: PdfShareMeta
): Promise<GeneratedPdfResult> {
  const assets = await getAssets(company);
  const res = await runPdfTask({
    kind: 'tallyLedger',
    statement,
    company,
    orientation,
    assets: { ...assets },
  });
  return {
    ...res,
    shareMeta: shareMeta || {
      partyName: statement.accountName,
      docNo: `${statement.role.toUpperCase()}-${statement.accountName}`,
      summaryText: `Tally Account Statement (${statement.fy}): ${statement.accountName} | Closing: Rs.${statement.closingBalance.toFixed(2)} ${statement.closingSide}`,
    },
  };
}

export async function generateEntityKycPDF(params: {
  role: 'Driver' | 'Broker' | 'Lorry Owner' | 'Vehicle';
  recordName: string;
  fields: Array<{ label: string; value: string }>;
  attachedImageDataUrl?: string;
  company: CompanySettings;
  orientation?: PdfOrientation;
  shareMeta?: PdfShareMeta;
}): Promise<GeneratedPdfResult> {
  const assets = await getAssets(params.company);
  const res = await runPdfTask({
    kind: 'entityKyc',
    role: params.role,
    recordName: params.recordName,
    fields: params.fields,
    attachedImageDataUrl: params.attachedImageDataUrl,
    company: params.company,
    orientation: params.orientation || 'p',
    assets: { ...assets },
  }, params.shareMeta);
  return {
    ...res,
    shareMeta: params.shareMeta || {
      partyName: params.recordName,
      docNo: `${params.role} KYC`,
    },
  };
}

export function downloadPdfDirect(pdf: GeneratedPdfResult): void {
  const a = document.createElement('a');
  a.href = pdf.blobUrl;
  a.download = pdf.fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function printPdfDirect(pdf: GeneratedPdfResult): void {
  const existing = document.getElementById('drc-silent-print-iframe') as HTMLIFrameElement | null;
  if (existing) {
    existing.remove();
  }
  const iframe = document.createElement('iframe');
  iframe.id = 'drc-silent-print-iframe';
  iframe.title = pdf.title || 'DRC Print Job';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '1px';
  iframe.style.height = '1px';
  iframe.style.opacity = '0.01';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = '0';

  let triggered = false;
  const triggerPrint = () => {
    if (triggered) return;
    triggered = true;
    try {
      const win = iframe.contentWindow;
      if (win) {
        win.focus();
        win.print();
        return;
      }
    } catch {
      // Fallback to download if browser blocks embedded PDF print
    }
    downloadPdfDirect(pdf);
  };

  iframe.onload = () => {
    setTimeout(triggerPrint, 60);
  };
  iframe.src = pdf.blobUrl;
  document.body.appendChild(iframe);
}

export interface OperatingBookPdfPart {
  partTitle: string;
  subtitle: string;
  items: Array<{
    numEn: string;
    en: string;
    numBn: string;
    bn: string;
  }>;
}

/**
 * Generates an A4 Portrait Low-KB Bilingual Operating Book PDF (English + বাংলা)
 * using HTML5 Canvas UTF-8 system font rasterization so Bengali typography prints crisply on all OS.
 */
export async function generateOperatingBookPDF(params: {
  bookTitle: string;
  company: CompanySettings;
  parts: OperatingBookPdfPart[];
  fileName?: string;
}): Promise<GeneratedPdfResult> {
  const pageW = 1120;
  const pageH = 1584; // A4 Portrait ratio (~1:1.414)
  const padX = 56;
  const maxTextW = pageW - padX * 2;
  const bottomLimit = pageH - 64;

  const pages: string[] = [];
  let canvas = document.createElement('canvas');
  canvas.width = pageW;
  canvas.height = pageH;
  let ctx = canvas.getContext('2d')!;
  let y = 0;

  const initPage = (pageNum: number) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageW, pageH);
    ctx.strokeStyle = '#1e3a8a';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 24, pageW - 48, pageH - 48);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 20px "Noto Sans", "Segoe UI", Arial, sans-serif';
    ctx.fillText(params.company.companyName || 'DOLPHIN ROAD CARRIER', padX, 62);
    ctx.fillStyle = '#1d4ed8';
    ctx.font = 'bold 14px "Noto Sans", Arial, sans-serif';
    ctx.fillText(params.bookTitle, padX, 86);
    ctx.fillStyle = '#64748b';
    ctx.font = '12px Arial, sans-serif';
    ctx.fillText(`Page ${pageNum}`, pageW - padX - 60, 62);

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, 98);
    ctx.lineTo(pageW - padX, 98);
    ctx.stroke();
    y = 124;
  };

  const pushPageAndReset = () => {
    pages.push(canvas.toDataURL('image/jpeg', 0.78));
    canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    ctx = canvas.getContext('2d')!;
    initPage(pages.length + 1);
  };

  const wrapLines = (text: string, font: string, maxW: number): string[] => {
    ctx.font = font;
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = '';
    for (const w of words) {
      const test = current ? `${current} ${w}` : w;
      if (ctx.measureText(test).width > maxW && current) {
        lines.push(current);
        current = w;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  initPage(1);

  for (const part of params.parts) {
    if (y + 90 > bottomLimit) {
      pushPageAndReset();
    }
    // Bold part header bar
    ctx.fillStyle = '#eff6ff';
    ctx.fillRect(padX, y, maxTextW, 46);
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(padX, y, maxTextW, 46);
    ctx.fillStyle = '#1e3a8a';
    ctx.font = 'bold 18px "Noto Sans", "Segoe UI", Arial, sans-serif';
    ctx.fillText(part.partTitle, padX + 14, y + 22);
    ctx.fillStyle = '#475569';
    ctx.font = '12px "Noto Sans", "Noto Sans Bengali", "Nirmala UI", sans-serif';
    ctx.fillText(part.subtitle, padX + 14, y + 39);
    y += 62;

    for (const item of part.items) {
      const enFont = 'bold 14px "Segoe UI", Arial, sans-serif';
      const bnFont = '14px "Noto Sans Bengali", "Nirmala UI", "Vrinda", Arial, sans-serif';
      const enLines = wrapLines(`${item.numEn} ${item.en}`, enFont, maxTextW - 12);
      const bnLines = wrapLines(`${item.numBn} ${item.bn}`, bnFont, maxTextW - 12);
      const neededH = enLines.length * 20 + bnLines.length * 21 + 16;

      if (y + neededH > bottomLimit) {
        pushPageAndReset();
      }

      ctx.fillStyle = '#0f172a';
      ctx.font = enFont;
      for (const ln of enLines) {
        ctx.fillText(ln, padX + 4, y);
        y += 20;
      }

      ctx.fillStyle = '#065f46';
      ctx.font = bnFont;
      for (const ln of bnLines) {
        ctx.fillText(ln, padX + 4, y);
        y += 21;
      }

      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, y - 6);
      ctx.lineTo(pageW - padX, y - 6);
      ctx.stroke();
      y += 10;
    }
    y += 10;
  }

  pages.push(canvas.toDataURL('image/jpeg', 0.78));

  const assets = await getAssets(params.company);
  return runPdfTask({
    kind: 'imagePages',
    pages,
    title: params.bookTitle,
    fileName: params.fileName || 'DRC_Operating_Book_Bilingual.pdf',
    company: params.company,
    orientation: 'p',
    assets: { ...assets },
  });
}

