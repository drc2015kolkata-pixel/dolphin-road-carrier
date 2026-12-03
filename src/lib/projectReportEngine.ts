import { jsPDF } from 'jspdf';
import { CompanySettings } from '../types/erp';
import { GeneratedPdfResult } from './pdfEngine';
import { CLIENT_APP_VERSION, CLIENT_BUILD_TIME } from './versionSync';
import type { AiDoctorReport, DailyErrorCleanerReport } from './selfHealing';

export const APP_REPORT_BUILD_SIGNATURE = `${CLIENT_APP_VERSION}__${CLIENT_BUILD_TIME}__PART3_V3`;

export interface ProjectReportContext {
  company: CompanySettings;
  activeFy: string;
  counts: {
    parties: number;
    vehicles: number;
    drivers: number;
    consignments: number;
    invoices: number;
    lorryHires: number;
    transactions: number;
    quotations: number;
    declarations: number;
    bankReceipts: number;
    logisticsDockets: number;
    logisticsInvoices: number;
  };
  aiDoctorReport?: AiDoctorReport | null;
  last24hCleanerReport?: DailyErrorCleanerReport | null;
  appOrigin?: string;
}

const DEFAULT_DRC_RING_LOGO_URL =
  '/assets/aistudio/WhatsApp_Image_2026-11-16_at_11.55.22_PM__2__3293db0a.jpeg';

async function loadImageDataUrl(url?: string): Promise<string | undefined> {
  const src = String(url || '').trim() || DEFAULT_DRC_RING_LOGO_URL;
  if (typeof document === 'undefined') return undefined;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = src;
    });
    const canvas = document.createElement('canvas');
    const size = 240;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.86);
  } catch {
    return undefined;
  }
}

/**
 * Draws crisp vector grid tables directly via jsPDF primitives without extra bundle dependencies.
 */
function drawVectorTable(
  doc: jsPDF,
  opts: {
    startX: number;
    startY: number;
    headers: string[];
    rows: string[][];
    colWidths: number[];
    headerFill: readonly [number, number, number];
    striped?: boolean;
  }
): number {
  const { startX, headers, rows, colWidths, headerFill, striped = false } = opts;
  let y = opts.startY;
  const totalW = colWidths.reduce((s, w) => s + w, 0);

  // Header row
  const headerHeight = 8;
  doc.setFillColor(headerFill[0], headerFill[1], headerFill[2]);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.25);
  doc.rect(startX, y, totalW, headerHeight, 'FD');

  let hx = startX;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(255, 255, 255);
  headers.forEach((h, idx) => {
    const cw = colWidths[idx] || 40;
    if (idx > 0) doc.line(hx, y, hx, y + headerHeight);
    doc.text(h, hx + 2.2, y + 5.4);
    hx += cw;
  });
  y += headerHeight;

  // Body rows
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  rows.forEach((row, rIdx) => {
    const wrappedCells = row.map((cell, cIdx) => {
      const cw = (colWidths[cIdx] || 40) - 4;
      return doc.splitTextToSize(String(cell || ''), cw) as string[];
    });
    const maxLines = Math.max(1, ...wrappedCells.map((lines) => lines.length));
    const rowH = Math.max(7, maxLines * 4 + 3);

    if (striped && rIdx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(startX, y, totalW, rowH, 'FD');
    } else {
      doc.setFillColor(255, 255, 255);
      doc.rect(startX, y, totalW, rowH, 'FD');
    }

    let cx = startX;
    doc.setTextColor(15, 23, 42);
    wrappedCells.forEach((lines, cIdx) => {
      const cw = colWidths[cIdx] || 40;
      if (cIdx > 0) {
        doc.setDrawColor(203, 213, 225);
        doc.line(cx, y, cx, y + rowH);
      }
      if (cIdx === 0) doc.setFont('helvetica', 'bold');
      else doc.setFont('helvetica', 'normal');
      lines.forEach((ln, lineIdx) => {
        doc.text(ln, cx + 2.2, y + 4.8 + lineIdx * 3.9);
      });
      cx += cw;
    });

    y += rowH;
  });

  return y;
}

/**
 * Renders crisp Unicode Bengali + English blocks onto an offscreen canvas PNG so
 * jsPDF renders Bengali glyphs cleanly without encoding scrambling.
 */
function renderUnicodeTextBlockToPng(params: {
  lines: Array<{
    text: string;
    bold?: boolean;
    color?: string;
    fontSizePx?: number;
  }>;
  widthPx?: number;
  bgColor?: string;
  borderColor?: string;
}): { dataUrl: string; heightMm: number; widthMm: number } | null {
  if (typeof document === 'undefined') return null;
  try {
    const scale = 2;
    const widthPx = params.widthPx || 1100;
    const padX = 24;
    const padY = 20;

    const measureCanvas = document.createElement('canvas');
    const mCtx = measureCanvas.getContext('2d');
    if (!mCtx) return null;

    const wrappedRows: Array<{
      text: string;
      font: string;
      color: string;
      lineHeightPx: number;
    }> = [];

    const maxTextWidth = widthPx - padX * 2;
    for (const item of params.lines) {
      const size = item.fontSizePx || 24;
      const weight = item.bold ? '700' : '500';
      const font = `${weight} ${size}px "Noto Sans Bengali", "Nirmala UI", "Kohinoor Bangla", "Segoe UI", Arial, sans-serif`;
      const color = item.color || '#0F172A';
      const lineHeightPx = Math.round(size * 1.45);
      mCtx.font = font;

      const words = String(item.text || '').split(/\s+/);
      let current = '';
      for (const word of words) {
        const probe = current ? `${current} ${word}` : word;
        if (mCtx.measureText(probe).width > maxTextWidth && current) {
          wrappedRows.push({ text: current, font, color, lineHeightPx });
          current = word;
        } else {
          current = probe;
        }
      }
      if (current) {
        wrappedRows.push({ text: current, font, color, lineHeightPx });
      }
    }

    const totalTextHeight = wrappedRows.reduce((s, r) => s + r.lineHeightPx, 0);
    const heightPx = Math.max(80, totalTextHeight + padY * 2);

    const canvas = document.createElement('canvas');
    canvas.width = widthPx * scale;
    canvas.height = heightPx * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.scale(scale, scale);
    ctx.fillStyle = params.bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, widthPx, heightPx);

    if (params.borderColor) {
      ctx.strokeStyle = params.borderColor;
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, widthPx - 2, heightPx - 2);
    }

    let y = padY;
    ctx.textBaseline = 'top';
    for (const row of wrappedRows) {
      ctx.font = row.font;
      ctx.fillStyle = row.color;
      ctx.fillText(row.text, padX, y);
      y += row.lineHeightPx;
    }

    const widthMm = 186;
    const heightMm = Number(((heightPx / widthPx) * widthMm).toFixed(2));
    return {
      dataUrl: canvas.toDataURL('image/png'),
      heightMm,
      widthMm,
    };
  } catch {
    return null;
  }
}

export function generateProjectReportAiBlueprint(ctx: ProjectReportContext): {
  jsonBlueprint: Record<string, unknown>;
  masterPromptText: string;
} {
  const origin =
    ctx.appOrigin || (typeof window !== 'undefined' ? window.location.origin : 'https://erp.dolphinroadcarrier.in');

  const jsonBlueprint = {
    project: 'Dolphin Road Carriers — Unified Multi-Division Transport ERP',
    signature: APP_REPORT_BUILD_SIGNATURE,
    version: CLIENT_APP_VERSION,
    buildTime: CLIENT_BUILD_TIME,
    generatedAt: new Date().toISOString(),
    appUrl: origin,
    company: {
      name: ctx.company.companyName,
      gstin: ctx.company.gstin,
      pan: ctx.company.pan,
      activeFy: ctx.activeFy,
      divisions: ['FTL', 'LOGISTICS', 'PTL', 'COURIER'],
      officialPartyEmail: 'drc.kolkata1@gmail.com',
      isolatedDriveEmail: 'drc.2015kolkata@gmail.com',
    },
    architecture: {
      frontend: 'React 19 + TypeScript + Vite PWA + Tailwind CSS + Lucide Icons',
      backend: 'Express 5 (server.ts) + @google/genai (gemini-4-hydrogen, ThinkingLevel.LOW)',
      storage: 'Firebase Firestore + IndexedDB Offline Mirror + LocalStorage Drafts + Google Drive SHA-256 Vault',
      pdfEngine: 'jsPDF + PDF.js Parser + Client-Side QR & Low-KB Image Compression',
    },
    firestoreCollections: [
      'settings',
      'parties',
      'vehicles',
      'drivers',
      'consignments',
      'invoices',
      'quotations',
      'lorry_hires',
      'transactions',
      'declarations_194c',
      'bank_receipts',
      'trip_expenses',
      'staff_accounts',
      'staff_commissions',
      'activity_logs',
      'staff_presence',
      'logistics_parties',
      'logistics_vehicles',
      'logistics_drivers',
      'logistics_dockets',
      'logistics_manifests',
      'logistics_invoices',
      'logistics_ledgers',
    ],
    apiEndpoints: [
      { method: 'GET', path: '/api/health', purpose: 'Server health + Gemini availability check' },
      { method: 'GET', path: '/api/version', purpose: 'Client-server PWA auto-reload version sync' },
      { method: 'POST', path: '/api/ocr/scan-eway-bill', purpose: 'AI vision OCR for E-Way Bill / LR / POD / Stamped Bill' },
      { method: 'POST', path: '/api/ai/formula-audit', purpose: '15/30-day Deep Formula & Bug Auto-Repair audit' },
      { method: 'POST', path: '/api/ai/bank-statement-parse', purpose: 'Auto Voucher AI bank credit/debit parser' },
      { method: 'POST', path: '/api/ai/voice-route', purpose: 'Universal Bengali + English natural voice command router' },
    ],
    part1Features: [
      'Master System Kill-Switch (halting syncs/AI/staff screens when OFF)',
      'Deep Storage Wipe + Selective Delete Checklist across IndexedDB, LocalStorage, CacheStorage & Firestore',
      '5-Copy Simultaneous Bilty (LR) Print Engine with Copy Labels 1..5',
      'Rich pastel screen background + Pure #FFFFFF @media print / PDF output',
      'Section 194C Non-Deduction Declaration strictly logo-only (zero stamp clutter)',
    ],
    part2Features: [
      'Separate FY 2025-26 & FY 2026-27 KURVFP (.DBF + .FPT/.DBT) Importers',
      'Automatic skip of VFP runtime/index files (.exe, .fxp, .app, .dll, .prg, .cdx, .dbc) + Scratch cleaner',
      'Strict 1:1 Field Mapping across Party, Driver, Vehicle, Broker, Owner, Bilty, Lorry Hire & Bill',
      'FY 2025-26 -> FY 2026-27 Automatic Year-End Balance Carry-Forward Engine',
    ],
    part3Features: [
      'Universal Bilingual Voice AI (English + বাংলা) linked to every screen, draft fill, ledger lookup, doc preview/print, Balance Sheet, Backup & Cleaner',
      'Live Self-Updating Shareable Project Report Book (English + বাংলা PDF & Markdown) synced to Google Drive Dolphin_Road_Carrier_Backup/Project Report.pdf',
      'Daily 24h Automatic Error Cleaner + Self-Healing AI Diagnostic Doctor repairing broken links, orphans, duplicate serials & stale caches non-destructively',
    ],
    liveRecordCounts: ctx.counts,
  };

  const masterPromptText = [
    `# AI MASTER RECREATION BLUEPRINT — DOLPHIN ROAD CARRIERS ERP`,
    `Version: ${CLIENT_APP_VERSION} (${APP_REPORT_BUILD_SIGNATURE})`,
    `Active FY: ${ctx.activeFy} | Company: ${ctx.company.companyName} | GSTIN: ${ctx.company.gstin || 'N/A'}`,
    ``,
    `## Prompt for Rebuilding or Extending This System:`,
    `Build a unified Indian Transport & Logistics ERP named "${ctx.company.companyName}" with 4 isolated divisions (FTL, LOGISTICS, PTL, COURIER), real-time Firestore + IndexedDB offline mirror, and Google Drive SHA-256 structured backups.`,
    `Implement:`,
    `1. Core Operations: Bilty / Consignment Note (5-Copy Print Engine), Lorry Hire & PAY 1-12 installments, Tax Invoice / Credit Note / Debit Note (5% RCM / 12% Forward / 0% Export), Quotation, Section 194C Declaration (logo-only), Bill Received Acknowledgement Ledger, Universal POD Scanner, and Auto Voucher Bank Reconciler.`,
    `2. Accounting & Ledgers: Strict Master vs Tally Role Ledger separation (Party, Broker, Owner, Driver, Vehicle, Staff), Trial Balance, Income & Expenditure, Balance Sheet, GSTR-1 / GSTR-3B / CDNR Hub, FY Carry-Forward.`,
    `3. FoxPro KURVFP Migration: Separate FY 2025-26 and FY 2026-27 .DBF/.FPT importers skipping program/index files (.exe/.fxp/.cdx/.dbc) with exact 1:1 field mapping.`,
    `4. Universal Bilingual Voice AI: Auto-ON SpeechRecognition + SpeechSynthesis (English & Bengali) backed by /api/ai/voice-route for screen navigation, form drafting, ledger lookup, doc preview/print, backup, and cleaner triggers.`,
    `5. Self-Healing Security & Governance: Master System Kill-Switch, Deep Storage Wipe + Selective Delete, 24h Automatic Error Cleaner (non-destructive), 15/30-day AI Formula Doctor, and live self-updating Project Report Book.`,
    ``,
    `## JSON Architecture Blueprint`,
    '```json',
    JSON.stringify(jsonBlueprint, null, 2),
    '```',
  ].join('\n');

  return { jsonBlueprint, masterPromptText };
}

export function generateProjectReportMarkdown(ctx: ProjectReportContext): string {
  const { masterPromptText } = generateProjectReportAiBlueprint(ctx);
  const cleaner = ctx.last24hCleanerReport;
  const doctor = ctx.aiDoctorReport;

  return [
    `# Dolphin Road Carriers ERP — Complete Project Report & Operating Book (প্রজেক্ট রিপোর্ট ও অপারেটিং বুক)`,
    `**Build Version:** ${CLIENT_APP_VERSION} | **Signature:** \`${APP_REPORT_BUILD_SIGNATURE}\` | **Generated:** ${new Date().toLocaleString('en-IN')}`,
    `**Company:** ${ctx.company.companyName} | **GSTIN:** ${ctx.company.gstin || 'Configured in Settings'} | **Active FY:** ${ctx.activeFy}`,
    ``,
    `---`,
    ``,
    `## 1. Executive System Overview (সিস্টেম পরিচিতি)`,
    `- **English:** Dolphin Road Carriers Unified ERP manages FTL, LOGISTICS, PTL, and COURIER divisions with offline-first IndexedDB persistence, real-time Cloud Firestore sync, 5-Copy Bilty printing, GST E-Way Bill OCR, Auto Bank Reconciliation, FoxPro KURVFP migration, and Google Drive SHA-256 backups.`,
    `- **বাংলা:** ডলফিন রোড ক্যারিয়ার্স ERP-তে FTL, LOGISTICS, PTL এবং COURIER চারটি ব্যবসা সম্পূর্ণ আলাদাভাবে চলে। এতে অফলাইন IndexedDB, লাইভ ক্লাউড সিঙ্ক, ৫-কপি বিল্টি প্রিন্ট, E-Way বিল OCR, অটো ব্যাংক ভাউচার, FoxPro ডেটা ইমপোর্ট এবং গুগল ড্রাইভ SHA-256 ব্যাকআপ রয়েছে।`,
    ``,
    `## 2. Live Database Snapshot (${ctx.activeFy})`,
    `| Module / Collection | Live Count | Purpose |`,
    `|---|---:|---|`,
    `| Billing Parties, Brokers & Owners | ${ctx.counts.parties} | Customer, Broker & Fleet Owner master ledger accounts |`,
    `| Lorry Fleet & Drivers | ${ctx.counts.vehicles + ctx.counts.drivers} | Vehicles (${ctx.counts.vehicles}) + Drivers (${ctx.counts.drivers}) with KYC expiry alerts |`,
    `| Bilty / Consignment Notes (CN) | ${ctx.counts.consignments} | FTL 5-Copy LRs (${ctx.counts.consignments}) + Logistics Dockets (${ctx.counts.logisticsDockets}) |`,
    `| Tax Invoices / Bills / Notes | ${ctx.counts.invoices + ctx.counts.logisticsInvoices} | GST Invoices, Credit/Debit Notes (${ctx.counts.invoices} FTL + ${ctx.counts.logisticsInvoices} Logistics) |`,
    `| Lorry Hires & Challans | ${ctx.counts.lorryHires} | Freight advances, PAY 1-12, POD locks & detention |`,
    `| Bank Receipts & Vouchers | ${ctx.counts.transactions + ctx.counts.bankReceipts} | Receipts/Payments (${ctx.counts.transactions}) + Auto Voucher rows (${ctx.counts.bankReceipts}) |`,
    `| Quotations & 194C Declarations | ${ctx.counts.quotations + ctx.counts.declarations} | Quotes (${ctx.counts.quotations}) + Section 194C Declarations (${ctx.counts.declarations}) |`,
    ``,
    `## 3. System Architecture & Data Flow Diagram`,
    '```mermaid',
    'flowchart LR',
    '  U[Staff / Admin UI + Voice AI EN/BN] --> M[React Modules: Bilty / Billing / Hire / Ledgers]',
    '  M --> IDB[(IndexedDB Offline Mirror + LocalStorage Drafts)]',
    '  M --> FS[(Firebase Firestore Multi-Branch Cloud)]',
    '  U --> API[Express Server /api/ai/voice-route + /api/ocr + /api/ai/formula-audit]',
    '  M --> PDF[Low-KB A4 PDF Engine: 5-Copy LR, Tax Invoice, 194C, Project Report]',
    '  FS --> GD[(Google Drive Isolated Vault + Dolphin_Road_Carrier_Backup/Project Report.pdf)]',
    '```',
    ``,
    `## 4. Universal Bilingual Voice Commands (বাংলা + English ভয়েস কমান্ড)`,
    `| Voice Command (English / বাংলা) | Instant Automated Action |`,
    `|---|---|`,
    `| \`বিল বানাও [Party]\` / \`Make bill for [Party]\` | Opens Tax Invoice Builder & auto-selects Party |`,
    `| \`সিএন বানাও [Details]\` / \`Create CN Kolkata to Patna\` | Opens Bilty / LR sheet & auto-fills Cities, Party, Truck, Weight & Freight |`,
    `| \`[Party]-র লেজার বার করো\` / \`Show [Party] ledger\` | Opens Party Tally Ledger & speaks live Closing Outstanding |`,
    `| \`[Bill/CN No] দেখাও বা প্রিন্ট করো\` / \`Print Bill 104\` | Finds matching Bill or CN, opens PDF Preview & triggers Print |`,
    `| \`ব্যালেন্স শিট দেখাও\` / \`Show Balance Sheet\` | Opens MIS Final Results directly on the Balance Sheet view |`,
    `| \`লরি হায়ার এন্ট্রি করো\` / \`Open Lorry Hire\` | Opens Lorry Hire & POD Challan screen (auto-fills truck/route if spoken) |`,
    `| \`ডিক্লারেশন বানাও\` / \`Open 194C Declaration\` | Opens Section 194C Declaration form (with Party prefill if named) |`,
    `| \`ব্যাকআপ নাও\` / \`Backup now\` | Opens Backup & runs SHA-256 + Structured Google Drive Sync immediately |`,
    `| \`এরর ক্লিন করো\` / \`Run Error Cleaner\` | Executes 24h Non-Destructive Error Cleaner + AI Doctor repair |`,
    `| \`প্রজেক্ট রিপোর্ট\` / \`Open Project Report\` | Regenerates this Project Report Book PDF & syncs to Google Drive |`,
    ``,
    `## 5. Security, FoxPro KURVFP Migration & Self-Healing Health`,
    `- **Part 1 Governance:** Master Kill-Switch, Deep Storage Wipe & Selective Delete, Pure \`#FFFFFF\` print/PDF styling, and clean Logo-only 194C Declarations.`,
    `- **Part 2 KURVFP Importers:** Dedicated FY 2025-26 & FY 2026-27 folder uploaders strictly excluding \`.exe/.fxp/.cdx/.dbc\` runtime files, separating Masters vs Role Ledgers, and auto-carrying closing balances across FYs.`,
    `- **Part 3 Self-Healing Status:**`,
    `  - AI Formula Doctor Score: **${doctor ? `${doctor.healthScore}/100 (${doctor.statusLabel})` : 'Active & Healthy'}**`,
    `  - Last 24h Automatic Error Cleaner: **${cleaner ? new Date(cleaner.ranAt).toLocaleString('en-IN') : 'Active (Auto every 24h)'}**`,
    cleaner
      ? `  - Cleaner Repairs Applied: Broken Links=${cleaner.brokenLedgerLinksFixed}, Orphans=${cleaner.orphanedRecordsFixed}, Duplicate Serials=${cleaner.duplicateSerialsResolved}, Stale Caches=${cleaner.staleCachesCleared}`
      : `  - Cleaner Mode: Non-destructive ledger link verification, orphan FY/truck healing, serial protection & cache cleanup.`,
    ``,
    `---`,
    ``,
    masterPromptText,
  ].join('\n');
}

export async function generateProjectReportBookPDF(
  ctx: ProjectReportContext
): Promise<GeneratedPdfResult> {
  const doc = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });
  const logoDataUrl = await loadImageDataUrl(ctx.company.logoDataUrl);
  const nowStr = new Date().toLocaleString('en-IN');

  const drawPageFrame = (pageNum: number, totalPages: number) => {
    doc.setDrawColor(13, 71, 161);
    doc.setLineWidth(0.6);
    doc.rect(7, 7, 196, 283);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${ctx.company.companyName} · Live Self-Updating Project Report (${CLIENT_APP_VERSION}) · FY ${ctx.activeFy}`,
      11,
      287
    );
    doc.text(`Page ${pageNum} of ${totalPages}`, 199, 287, { align: 'right' });
  };

  // ================= PAGE 1: ILLUSTRATED COVER & EXECUTIVE SUMMARY =================
  doc.setFillColor(13, 71, 161);
  doc.rect(7, 7, 196, 48, 'F');
  doc.setFillColor(245, 158, 11);
  doc.rect(7, 55, 196, 2.2, 'F');

  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(14, 13, 34, 34, 4, 4, 'F');
    doc.addImage(logoDataUrl, 'JPEG', 15.5, 14.5, 31, 31);
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text('DOLPHIN ROAD CARRIERS ERP', logoDataUrl ? 54 : 15, 23);
  doc.setFontSize(11);
  doc.setTextColor(253, 224, 71);
  doc.text('COMPLETE PROJECT REPORT BOOK & AI MASTER BLUEPRINT', logoDataUrl ? 54 : 15, 31);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(219, 234, 254);
  doc.text(
    `Build: ${CLIENT_APP_VERSION} · Signature: ${APP_REPORT_BUILD_SIGNATURE.slice(0, 38)}`,
    logoDataUrl ? 54 : 15,
    39
  );
  doc.text(
    `Generated: ${nowStr} · Active FY: ${ctx.activeFy} · GSTIN: ${ctx.company.gstin || 'Configured'}`,
    logoDataUrl ? 54 : 15,
    45
  );

  // Vector System Architecture Diagram Box
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(148, 163, 184);
  doc.roundedRect(12, 64, 186, 46, 2.5, 2.5, 'FD');
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('LIVE ERP ARCHITECTURE & DATA FLOW DIAGRAM', 16, 71);

  const nodes = [
    { x: 16, y: 78, w: 38, title: '1. UI + Voice AI', sub: 'EN + Bengali Auto-ON', fill: [219, 234, 254] as const },
    { x: 61, y: 78, w: 40, title: '2. 4 Divisions', sub: 'FTL / LOGI / PTL / COURIER', fill: [220, 252, 231] as const },
    { x: 108, y: 78, w: 41, title: '3. Offline + Cloud', sub: 'IndexedDB + Firestore', fill: [254, 243, 199] as const },
    { x: 156, y: 78, w: 37, title: '4. Drive Vault', sub: 'SHA-256 + Report PDF', fill: [237, 233, 254] as const },
  ];
  nodes.forEach((nd, idx) => {
    doc.setFillColor(nd.fill[0], nd.fill[1], nd.fill[2]);
    doc.setDrawColor(71, 85, 105);
    doc.roundedRect(nd.x, nd.y, nd.w, 22, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(nd.title, nd.x + nd.w / 2, nd.y + 9, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(51, 65, 85);
    doc.text(nd.sub, nd.x + nd.w / 2, nd.y + 15.5, { align: 'center' });
    if (idx < nodes.length - 1) {
      doc.setDrawColor(13, 71, 161);
      doc.setLineWidth(0.7);
      const ax = nd.x + nd.w;
      const nx = nodes[idx + 1].x;
      const ay = nd.y + 11;
      doc.line(ax + 0.5, ay, nx - 0.8, ay);
    }
  });

  // Bilingual Executive Summary Canvas Block (crisp Bengali + English)
  const coverBnBlock = renderUnicodeTextBlockToPng({
    bgColor: '#F0FDF4',
    borderColor: '#86EFAC',
    lines: [
      {
        text: 'সংক্ষিপ্ত পরিচিতি (Bilingual Executive Summary):',
        bold: true,
        color: '#065F46',
        fontSizePx: 25,
      },
      {
        text: 'ডলফিন রোড ক্যারিয়ার্স ERP-তে FTL, LOGISTICS, PTL ও COURIER চারটি ব্যবসা আলাদাভাবে চলে। প্রতিটি বিল্টি (৫-কপি LR), ট্যাক্স ইনভয়েস, ১৯৪সি ডিক্লারেশন, অটো ব্যাংক ভাউচার, FoxPro (FY 25-26 / 26-27) ডেটা ইমপোর্ট এবং বাংলা+ইংরেজি ভয়েস AI এক জায়গায় যুক্ত।',
        color: '#1E293B',
        fontSizePx: 22,
      },
      {
        text: 'এই রিপোর্ট প্রতি নতুন বিল্ড বা আপডেটের সাথে অটো-আপডেট হয়ে গুগল ড্রাইভে (Dolphin_Road_Carrier_Backup/Project Report.pdf) সংরক্ষিত হয়।',
        color: '#0F172A',
        fontSizePx: 21,
      },
    ],
  });

  let afterCoverY = 115;
  if (coverBnBlock) {
    doc.addImage(coverBnBlock.dataUrl, 'PNG', 12, afterCoverY, coverBnBlock.widthMm, coverBnBlock.heightMm);
    afterCoverY += coverBnBlock.heightMm + 5;
  }

  drawVectorTable(doc, {
    startX: 12,
    startY: afterCoverY,
    colWidths: [64, 42, 80],
    headerFill: [13, 71, 161],
    headers: ['ERP Module / Dataset', 'Live Count', 'Storage & Sync Engine'],
    rows: [
      ['Parties, Owners & Brokers', String(ctx.counts.parties), 'Firestore + IndexedDB + Structured Drive Folders'],
      ['Vehicles & Drivers Master', `${ctx.counts.vehicles} Trucks / ${ctx.counts.drivers} Drivers`, 'Vehicle_Numbers/ & Driver/ Drive Vaults + KYC Alerts'],
      ['Consignments / Bilty (LR)', `${ctx.counts.consignments} FTL / ${ctx.counts.logisticsDockets} Logi`, '5-Copy Print Engine + Smart OCR POD Scanner'],
      ['Tax Invoices / Credit & Debit Notes', `${ctx.counts.invoices} FTL / ${ctx.counts.logisticsInvoices} Logi`, 'RCM 5%, Forward 12%, Export 0% + Bill Received Register'],
      ['Lorry Hire Challans & Vouchers', `${ctx.counts.lorryHires} Challans / ${ctx.counts.transactions + ctx.counts.bankReceipts} Vouchers`, 'PAY 1-12 + POD Lock + Auto Voucher Reconciler'],
      ['Quotations & 194C Declarations', `${ctx.counts.quotations} Quotes / ${ctx.counts.declarations} Decl.`, 'Logo-Only 194C Print + 10-Sec Proforma Quote'],
    ],
  });

  // ================= PAGE 2: UNIVERSAL BILINGUAL VOICE AI GUIDE =================
  doc.addPage();
  doc.setFillColor(15, 23, 42);
  doc.rect(12, 13, 186, 13, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('CHAPTER 1: UNIVERSAL BILINGUAL VOICE AI (ENGLISH + BENGALI)', 16, 21.5);

  const voiceBnCanvas = renderUnicodeTextBlockToPng({
    bgColor: '#EFF6FF',
    borderColor: '#93C5FD',
    lines: [
      {
        text: 'ডলফিন ভয়েস AI-তে বাংলা ও ইংরেজি সম্পূর্ণ ভয়েস কমান্ড তালিকা:',
        bold: true,
        color: '#1E3A8A',
        fontSizePx: 25,
      },
      { text: '১. "বিল বানাও [পার্টির নাম]" / "Make bill for [Party]" -> ট্যাক্স ইনভয়েস খুলে পার্টি অটো-সিলেক্ট করে।', color: '#0F172A', fontSizePx: 21 },
      { text: '২. "সিএন বানাও [বিবরণ]" / "Create CN Kolkata to Patna" -> বিল্টি ফর্ম খুলে শহর, ট্রাক, ওজন ও ভাড়া ভরে দেয়।', color: '#0F172A', fontSizePx: 21 },
      { text: '৩. "[পার্টি]-র লেজার বার করো" / "Show [Party] ledger" -> পার্টি লেজার খুলে লাইভ আউটস্ট্যান্ডিং বলে শোনায়।', color: '#0F172A', fontSizePx: 21 },
      { text: '৪. "[বিল/সিএন নম্বর] দেখাও বা প্রিন্ট করো" / "Print Bill 104" -> বিল বা সিএন খুঁজে PDF প্রিভিউ ও প্রিন্ট চালায়।', color: '#0F172A', fontSizePx: 21 },
      { text: '৫. "ব্যালেন্স শিট দেখাও" / "Show Balance Sheet" -> সরাসরি MIS ব্যালেন্স শিট স্ক্রিন ওপেন করে।', color: '#0F172A', fontSizePx: 21 },
      { text: '৬. "লরি হায়ার এন্ট্রি করো" / "Open Lorry Hire" -> লরি হায়ার ও চালান ফর্ম খুলে তথ্য পূরণ করে।', color: '#0F172A', fontSizePx: 21 },
      { text: '৭. "ডিক্লারেশন বানাও" / "Open 194C" -> সেকশন ১৯৪সি ডিক্লারেশন ফর্ম ওপেন করে।', color: '#0F172A', fontSizePx: 21 },
      { text: '৮. "ব্যাকআপ নাও" / "এরর ক্লিন করো" / "প্রজেক্ট রিপোর্ট" -> ড্রাইভ ব্যাকআপ, ২৪-ঘণ্টা ক্লিনার বা এই রিপোর্ট চালায়।', color: '#0F172A', fontSizePx: 21 },
    ],
  });

  let yP2 = 31;
  if (voiceBnCanvas) {
    doc.addImage(voiceBnCanvas.dataUrl, 'PNG', 12, yP2, voiceBnCanvas.widthMm, voiceBnCanvas.heightMm);
    yP2 += voiceBnCanvas.heightMm + 6;
  }

  drawVectorTable(doc, {
    startX: 12,
    startY: yP2,
    colWidths: [58, 128],
    headerFill: [30, 58, 138],
    striped: true,
    headers: ['Voice Engine Layer', 'Implementation Details'],
    rows: [
      ['Browser Speech Stack', 'Continuous SpeechRecognition (en-IN / bn-IN) + SpeechSynthesis with 2 top-bar toggles (Voice ON/OFF, Language English/Bengali).'],
      ['Zero-Latency Offline Parser', 'Local regex/NLP parser executes instant navigation, party ledger queries, document serial lookup, and form field extraction in <2ms.'],
      ['Gemini Router (/api/ai/voice-route)', 'Server-side Gemini (ThinkingLevel.LOW + structured JSON schema) handles complex multi-clause natural Bengali & English speech.'],
      ['Safety Guardrails', 'Generic un-targeted "Save" or "Delete" commands never fire unattended; targeted lookups & prints execute cleanly on command.'],
    ],
  });

  // ================= PAGE 3: PART 1 & PART 2 CORE MODULES + FOXPRO MIGRATION =================
  doc.addPage();
  doc.setFillColor(6, 95, 70);
  doc.rect(12, 13, 186, 13, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('CHAPTER 2: GOVERNANCE, 5-COPY PRINT & KURVFP FY MIGRATION (PART 1 & PART 2)', 16, 21.5);

  const p3EndY = drawVectorTable(doc, {
    startX: 12,
    startY: 31,
    colWidths: [54, 132],
    headerFill: [6, 95, 70],
    headers: ['Part / Feature', 'Exact Engineering Behavior'],
    rows: [
      ['Master Kill-Switch', 'Switching OFF in Settings halts background syncs, watchdogs, AI scans, and locks non-Admin staff sessions immediately.'],
      ['Deep Wipe & Selective Delete', 'Safely wipes selected or all test/corrupt collections across IndexedDB, LocalStorage, CacheStorage & Firestore mirror.'],
      ['5-Copy LR Print Engine', 'Simultaneously prints 1. CONSIGNOR COPY, 2. CONSIGNEE COPY, 3. LORRY / DRIVER COPY, 4. TRANSPORTER / OFFICE COPY, 5. POD / EXTRA COPY.'],
      ['Screen Color vs White Print', 'Soft pastel UI backgrounds for ergonomic eye comfort on screen; @media print & PDF strictly enforce pure #FFFFFF background.'],
      ['Logo-Only 194C Declaration', 'Section 194C PDF displays official DRC circular logo and proprietor signature block without extra stamp clutter.'],
      ['KURVFP FY 25-26 & FY 26-27', 'Dedicated dual uploaders filter out .exe/.fxp/.app/.dll/.prg/.cdx/.dbc program files and import clean .DBF/.FPT data with 1:1 field mapping.'],
      ['FY Closing Carry-Forward', 'Automatically transfers FY 2025-26 closing Party, Broker, Owner & Truck balances into FY 2026-27 opening ledgers.'],
    ],
  });

  const p3BnCanvas = renderUnicodeTextBlockToPng({
    bgColor: '#FFFBEB',
    borderColor: '#FCD34D',
    lines: [
      { text: 'পার্ট ১ ও পার্ট ২ সুরক্ষা বৈশিষ্ট্য:', bold: true, color: '#92400E', fontSizePx: 24 },
      {
        text: 'মাস্টার কিল-সুইচ বন্ধ করলে সব স্টাফ স্ক্রিন ও ব্যাকগ্রাউন্ড টাস্ক তাৎক্ষণিক লক হয়। সিলেক্টিভ ডিলিট দিয়ে কেবল বাছাই করা টেবিল বা স্টোরেজ পরিষ্কার করা যায়। FY 2025-26 ও FY 2026-27 FoxPro ফোল্ডার আপলোডে কোনো প্রোগ্রাম/ইন্ডেক্স ফাইল (.exe/.fxp/.cdx) ঢোকে না এবং প্রতিটি কলাম আলাদা বক্সে সেট হয়।',
        color: '#1E293B',
        fontSizePx: 21,
      },
    ],
  });
  if (p3BnCanvas) {
    doc.addImage(p3BnCanvas.dataUrl, 'PNG', 12, p3EndY + 6, p3BnCanvas.widthMm, p3BnCanvas.heightMm);
  }

  // ================= PAGE 4: 24H AUTO ERROR CLEANER, DRIVE VAULT & AI BLUEPRINT =================
  doc.addPage();
  doc.setFillColor(49, 46, 129);
  doc.rect(12, 13, 186, 13, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('CHAPTER 3: 24-HOUR ERROR CLEANER, GOOGLE DRIVE HIERARCHY & AI BLUEPRINT', 16, 21.5);

  const cleaner = ctx.last24hCleanerReport;
  const doctor = ctx.aiDoctorReport;

  const p4EndY = drawVectorTable(doc, {
    startX: 12,
    startY: 31,
    colWidths: [56, 130],
    headerFill: [49, 46, 129],
    headers: ['Self-Healing / Cloud Module', 'Live Status & Protection Rules'],
    rows: [
      [
        'Daily 24h Automatic Error Cleaner',
        cleaner
          ? `Last Run: ${new Date(cleaner.ranAt).toLocaleString('en-IN')} | Fixed Links: ${cleaner.brokenLedgerLinksFixed}, Orphans: ${cleaner.orphanedRecordsFixed}, Dup Serials: ${cleaner.duplicateSerialsResolved}, Caches: ${cleaner.staleCachesCleared}`
          : 'Auto-runs every 24h + manual "Run Cleaner Now" button. Zero valid financial records deleted.',
      ],
      [
        'Embedded AI Diagnostic Doctor',
        doctor
          ? `Score: ${doctor.healthScore}/100 (${doctor.statusLabel}) · ${doctor.summaryEn}`
          : 'Runs on startup, 15-day & 30-day cycles to verify GST, RCM, TDS & Tally ledger totals.',
      ],
      [
        'Structured Google Drive Vault',
        'Auto-syncs Data_Files/<FY>, Driver/, Owner/, Broker/, Vehicle_Numbers/, SHA-256 Master Bundle & Dolphin_Road_Carrier_Backup/Project Report.pdf.',
      ],
      [
        'AI-Ready Master Blueprint',
        'Includes full TypeScript/React/Express/Firestore architecture, API contract, schemas & system prompt (copyable via "Copy AI Blueprint" in Settings).',
      ],
    ],
  });

  const p4BnCanvas = renderUnicodeTextBlockToPng({
    bgColor: '#F5F3FF',
    borderColor: '#C4B5FD',
    lines: [
      { text: '২৪-ঘণ্টা অটো এরর ক্লিনার ও AI ডায়াগনস্টিক সুরক্ষা:', bold: true, color: '#4C1D95', fontSizePx: 24 },
      {
        text: 'প্রতি ২৪ ঘণ্টায় (এবং Settings-এর "Run Cleaner Now" বাটনে) সিস্টেম নীরবে ভাঙা লেজার লিংক, অনাথ রেকর্ড, ডুপ্লিকেট সিরিয়াল নম্বর এবং পুরনো টেম্প ক্যাশ মেরামত করে—কোনো বৈধ অ্যাকাউন্টিং ডেটা না মুছেই।',
        color: '#1E293B',
        fontSizePx: 21,
      },
      {
        text: 'এক ক্লিকে সম্পূর্ণ প্রজেক্ট রিপোর্ট শেয়ার করুন (WhatsApp / Email / System Share) অথবা AI Blueprint কপি করে রাখুন।',
        color: '#065F46',
        fontSizePx: 21,
      },
    ],
  });
  if (p4BnCanvas) {
    doc.addImage(p4BnCanvas.dataUrl, 'PNG', 12, p4EndY + 6, p4BnCanvas.widthMm, p4BnCanvas.heightMm);
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    drawPageFrame(p, totalPages);
  }

  const arrayBuffer = doc.output('arraybuffer');
  const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
  const blobUrl = URL.createObjectURL(blob);
  const sizeKB = Math.max(1, Math.round(blob.size / 1024));

  return {
    blob,
    blobUrl,
    fileName: 'Project Report.pdf',
    sizeKB,
    title: 'Dolphin Road Carriers — Project Report Book (English + Bengali)',
    orientation: 'p',
    shareMeta: {
      partyName: ctx.company.companyName,
      docNo: APP_REPORT_BUILD_SIGNATURE,
      summaryText: `Live Project Report Book & AI Master Blueprint (${CLIENT_APP_VERSION})`,
    },
  };
}
