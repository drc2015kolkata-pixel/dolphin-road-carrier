import {
  autoCollectOldDataFiles,
  type AutoCollectedOldDataResult,
  type PreRejectedSourceEntry,
} from './foxproDbfImport';
import {
  scanUploadedFoxProFiles,
  type ScannedZipArchiveInfo,
  unpackFoxproZipInputsOnce,
  type FoxProFileScanReport,
} from './foxproFileScanner';
import {
  computeBytesSha256Hex,
  computeFileSha256Streaming,
  FOXPRO_RAW_CHUNK_BYTES,
  withRelativePathOnFile,
} from './foxproUploadStaging';
import type { ZipBatchProgress } from './zipBatchReader';
import type {
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import type { FoxProZipWorkerMessage, FoxProZipWorkerRequest } from '../workers/foxproZipWorker';

let sharedFoxproWorker: Worker | null = null;
let workerCounter = 0;

function getOrCreateFoxproWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (sharedFoxproWorker) return sharedFoxproWorker;
  try {
    sharedFoxproWorker = new Worker(new URL('../workers/foxproZipWorker.ts', import.meta.url), {
      type: 'module',
    });
    return sharedFoxproWorker;
  } catch {
    return null;
  }
}

export function terminateFoxproWorker(): void {
  if (sharedFoxproWorker) {
    try {
      sharedFoxproWorker.terminate();
    } catch {
      // Ignore worker termination error
    }
    sharedFoxproWorker = null;
  }
}

function nextReqId(prefix: string): string {
  workerCounter += 1;
  return `${prefix}_${Date.now()}_${workerCounter}`;
}

export async function sliceAndHashChunkInWorker(params: {
  file: File;
  offset: number;
  end: number;
  signal?: AbortSignal;
}): Promise<{ buffer: ArrayBuffer; chunkSha256: string }> {
  const { file, offset, end, signal } = params;
  if (signal?.aborted) {
    throw new DOMException('Cancelled by user', 'AbortError');
  }

  const worker = getOrCreateFoxproWorker();
  if (!worker) {
    const buffer = await file.slice(offset, end).arrayBuffer();
    const chunkSha256 = await computeBytesSha256Hex(new Uint8Array(buffer));
    return { buffer, chunkSha256 };
  }

  const requestId = nextReqId('chunk');
  return new Promise<{ buffer: ArrayBuffer; chunkSha256: string }>((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      worker.postMessage({ type: 'CANCEL_REQUEST', requestId } satisfies FoxProZipWorkerRequest);
      reject(new DOMException('Cancelled by user', 'AbortError'));
    };
    const onErr = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || 'FoxPro ZIP worker slice error'));
    };
    const onMsg = (ev: MessageEvent<FoxProZipWorkerMessage>) => {
      const m = ev.data;
      if (!m || m.requestId !== requestId) return;
      if (m.type === 'chunk_slice_result') {
        cleanup();
        resolve({ buffer: m.buffer, chunkSha256: m.chunkSha256 });
      } else if (m.type === 'error') {
        cleanup();
        reject(
          m.cancelled
            ? new DOMException('Cancelled by user', 'AbortError')
            : new Error(m.error)
        );
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    worker.postMessage({
      type: 'SLICE_AND_HASH_CHUNK',
      requestId,
      file,
      offset,
      end,
    } satisfies FoxProZipWorkerRequest);
  });
}

export async function computeFileSha256InWorker(params: {
  file: File;
  chunkBytes?: number;
  signal?: AbortSignal;
  onHashProgress?: (info: {
    hashedBytes: number;
    totalBytes: number;
    chunkIndex: number;
    totalChunks: number;
  }) => void;
}): Promise<string> {
  const { file, chunkBytes = FOXPRO_RAW_CHUNK_BYTES, signal, onHashProgress } = params;
  if (signal?.aborted) {
    throw new DOMException('Cancelled by user', 'AbortError');
  }

  const worker = getOrCreateFoxproWorker();
  if (!worker) {
    return computeFileSha256Streaming(file, chunkBytes, undefined, signal);
  }

  const requestId = nextReqId('sha');
  return new Promise<string>((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      worker.postMessage({ type: 'CANCEL_REQUEST', requestId } satisfies FoxProZipWorkerRequest);
      reject(new DOMException('Cancelled by user', 'AbortError'));
    };
    const onErr = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || 'FoxPro ZIP worker SHA-256 error'));
    };
    const onMsg = (ev: MessageEvent<FoxProZipWorkerMessage>) => {
      const m = ev.data;
      if (!m || m.requestId !== requestId) return;
      if (m.type === 'hash_progress') {
        onHashProgress?.({
          hashedBytes: m.hashedBytes,
          totalBytes: m.totalBytes,
          chunkIndex: m.chunkIndex,
          totalChunks: m.totalChunks,
        });
      } else if (m.type === 'sha256_result') {
        cleanup();
        resolve(m.sha256);
      } else if (m.type === 'error') {
        cleanup();
        reject(
          m.cancelled
            ? new DOMException('Cancelled by user', 'AbortError')
            : new Error(m.error)
        );
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    worker.postMessage({
      type: 'COMPUTE_FILE_SHA256',
      requestId,
      file,
      chunkBytes,
    } satisfies FoxProZipWorkerRequest);
  });
}

export async function scanFoxProSourcesInWorker(params: {
  files: File[];
  preRejectedEntries: PreRejectedSourceEntry[];
  clientZipSummaries?: ScannedZipArchiveInfo[];
  activeFy: string;
  forcedTargetFy?: string;
  bankAccountName: string;
  ownerUid: string;
  branchCode: string;
  staffCode: string;
  existingInvoices: Invoice[];
  existingParties: Party[];
  existingVehicles: Vehicle[];
  existingDrivers: Driver[];
  existingConsignments: ConsignmentNote[];
  existingLorryHires: LorryHire[];
  existingTransactions: TransactionRecord[];
  signal?: AbortSignal;
  onProgress?: (info: { phaseIndex: 1 | 2; phaseLabel: string; progress: ZipBatchProgress }) => void;
}): Promise<{
  pureScan: FoxProFileScanReport;
  semanticRes: AutoCollectedOldDataResult;
}> {
  if (params.signal?.aborted) {
    throw new DOMException('Cancelled by user', 'AbortError');
  }

  const relativePaths = params.files.map((f) =>
    ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
  );

  const worker = getOrCreateFoxproWorker();
  if (!worker) {
    const restored = params.files.map((f, idx) =>
      relativePaths[idx] ? withRelativePathOnFile(f, relativePaths[idx]) : f
    );
    const unpacked = await unpackFoxproZipInputsOnce({
      files: restored,
      onProgress: (progress) =>
        params.onProgress?.({
          phaseIndex: 1,
          phaseLabel: 'Phase 1/2 Unpacking Archive Batches (Single-Pass)',
          progress,
        }),
    });
    if (params.clientZipSummaries && params.clientZipSummaries.length > 0) {
      for (const cz of params.clientZipSummaries) {
        unpacked.zipArchives.push(cz);
        unpacked.zipEntriesDiscovered += cz.totalEntries;
        unpacked.zipEntriesChecked += cz.entriesChecked;
        unpacked.batchesProcessed += cz.batchesProcessed;
      }
    }
    const combinedPreRejected = [...params.preRejectedEntries, ...unpacked.extraPreRejected];
    const pureScan = await scanUploadedFoxProFiles({
      files: unpacked.looseFiles,
      preRejectedEntries: combinedPreRejected,
      preExtractedZipMeta: unpacked,
      onProgress: (progress) =>
        params.onProgress?.({
          phaseIndex: 1,
          phaseLabel: 'Phase 1/2 Inspecting DBF Structures & Memo Links',
          progress,
        }),
    });
    const semanticRes = await autoCollectOldDataFiles({
      files: unpacked.looseFiles,
      activeFy: params.activeFy,
      forcedTargetFy: params.forcedTargetFy,
      kurvfpMode: Boolean(params.forcedTargetFy),
      bankAccountName: params.bankAccountName,
      ownerUid: params.ownerUid,
      branchCode: params.branchCode,
      staffCode: params.staffCode,
      existingInvoices: params.existingInvoices,
      existingParties: params.existingParties,
      existingVehicles: params.existingVehicles,
      existingDrivers: params.existingDrivers,
      existingConsignments: params.existingConsignments,
      existingLorryHires: params.existingLorryHires,
      existingTransactions: params.existingTransactions,
      preRejectedEntries: combinedPreRejected,
      previewOnly: true,
      onZipProgress: (progress) =>
        params.onProgress?.({
          phaseIndex: 2,
          phaseLabel: 'Phase 2/2 Verifying Field Mapping & Read-Only Dry-Run',
          progress,
        }),
    });
    if (unpacked.zipArchives.length > 0 && semanticRes.zipSummaries.length === 0) {
      semanticRes.zipSummaries = unpacked.zipArchives.map((z) => ({
        zipName: z.zipPath,
        entryCount: z.totalEntries,
        extractedDataFiles: z.extractedDataFiles,
        skippedProgramFiles: 0,
        skippedUnsafeFiles: 0,
        skippedScratchFiles: 0,
      }));
      if (semanticRes.sourceAudit) {
        semanticRes.sourceAudit.zipArchivesCount = Math.max(
          semanticRes.sourceAudit.zipArchivesCount,
          unpacked.zipArchives.length
        );
      }
    }
    return { pureScan, semanticRes };
  }

  // Ensure every entry transferred via postMessage is a real File/Blob (structured-cloneable)
  const cloneableFiles: File[] = [];
  for (let i = 0; i < params.files.length; i += 1) {
    const f = params.files[i];
    if (typeof File !== 'undefined' && f instanceof File) {
      cloneableFiles.push(f);
    } else if (typeof File !== 'undefined') {
      const ab = await f.arrayBuffer();
      cloneableFiles.push(
        new File([ab], f.name, {
          type: f.type || 'application/octet-stream',
          lastModified: f.lastModified || Date.now(),
        })
      );
    } else {
      cloneableFiles.push(f);
    }
  }

  const requestId = nextReqId('scan');
  return new Promise<{ pureScan: FoxProFileScanReport; semanticRes: AutoCollectedOldDataResult }>(
    (resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener('message', onMsg);
        worker.removeEventListener('error', onErr);
        params.signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        worker.postMessage({ type: 'CANCEL_REQUEST', requestId } satisfies FoxProZipWorkerRequest);
        terminateFoxproWorker();
        reject(new DOMException('Cancelled by user', 'AbortError'));
      };
      const onErr = (ev: ErrorEvent) => {
        cleanup();
        reject(new Error(ev.message || 'FoxPro ZIP worker scan crashed'));
      };
      const onMsg = (ev: MessageEvent<FoxProZipWorkerMessage>) => {
        const m = ev.data;
        if (!m || m.requestId !== requestId) return;
        if (m.type === 'scan_progress') {
          params.onProgress?.({
            phaseIndex: m.phaseIndex,
            phaseLabel: m.phaseLabel,
            progress: m.progress,
          });
        } else if (m.type === 'scan_result') {
          cleanup();
          resolve({ pureScan: m.pureScan, semanticRes: m.semanticRes });
        } else if (m.type === 'error') {
          cleanup();
          reject(
            m.cancelled
              ? new DOMException('Cancelled by user', 'AbortError')
              : new Error(m.error)
          );
        }
      };

      params.signal?.addEventListener('abort', onAbort, { once: true });
      worker.addEventListener('message', onMsg);
      worker.addEventListener('error', onErr);
      worker.postMessage({
        type: 'SCAN_FOXPRO_SINGLE_PASS',
        requestId,
        files: cloneableFiles,
        relativePaths,
        ...(params.clientZipSummaries ? { clientZipSummaries: params.clientZipSummaries } : {}),
        preRejectedEntries: params.preRejectedEntries,
        activeFy: params.activeFy,
        forcedTargetFy: params.forcedTargetFy,
        bankAccountName: params.bankAccountName,
        ownerUid: params.ownerUid,
        branchCode: params.branchCode,
        staffCode: params.staffCode,
        existingInvoices: params.existingInvoices,
        existingParties: params.existingParties,
        existingVehicles: params.existingVehicles,
        existingDrivers: params.existingDrivers,
        existingConsignments: params.existingConsignments,
        existingLorryHires: params.existingLorryHires,
        existingTransactions: params.existingTransactions,
      } satisfies FoxProZipWorkerRequest);
    }
  );
}
