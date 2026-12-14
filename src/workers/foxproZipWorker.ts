import {
  autoCollectOldDataFiles,
  type AutoCollectedOldDataResult,
  type PreRejectedSourceEntry,
} from '../lib/foxproDbfImport';
import {
  scanUploadedFoxProFiles,
  type ScannedZipArchiveInfo,
  unpackFoxproZipInputsOnce,
  type FoxProFileScanReport,
} from '../lib/foxproFileScanner';
import {
  computeBytesSha256Hex,
  FOXPRO_RAW_CHUNK_BYTES,
  StreamingSha256,
  withRelativePathOnFile,
} from '../lib/foxproUploadStaging';
import type { ZipBatchProgress } from '../lib/zipBatchReader';
import type {
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';

export type FoxProZipWorkerRequest =
  | {
      type: 'CANCEL_REQUEST';
      requestId: string;
    }
  | {
      type: 'COMPUTE_FILE_SHA256';
      requestId: string;
      file: File;
      chunkBytes?: number;
    }
  | {
      type: 'SLICE_AND_HASH_CHUNK';
      requestId: string;
      file: File;
      offset: number;
      end: number;
    }
  | {
      type: 'SCAN_FOXPRO_SINGLE_PASS';
      requestId: string;
      files: File[];
      relativePaths?: string[];
      clientZipSummaries?: ScannedZipArchiveInfo[];
      preRejectedEntries: PreRejectedSourceEntry[];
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
    };

export type FoxProZipWorkerMessage =
  | {
      type: 'hash_progress';
      requestId: string;
      hashedBytes: number;
      totalBytes: number;
      chunkIndex: number;
      totalChunks: number;
    }
  | {
      type: 'scan_progress';
      requestId: string;
      phaseIndex: 1 | 2;
      phaseLabel: string;
      progress: ZipBatchProgress;
    }
  | {
      type: 'sha256_result';
      requestId: string;
      ok: true;
      sha256: string;
    }
  | {
      type: 'chunk_slice_result';
      requestId: string;
      ok: true;
      buffer: ArrayBuffer;
      chunkSha256: string;
    }
  | {
      type: 'scan_result';
      requestId: string;
      ok: true;
      pureScan: FoxProFileScanReport;
      semanticRes: AutoCollectedOldDataResult;
    }
  | {
      type: 'error';
      requestId: string;
      ok: false;
      cancelled?: boolean;
      error: string;
    };

const cancelledRequestIds = new Set<string>();

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<FoxProZipWorkerRequest>) => void) | null;
  postMessage: (message: FoxProZipWorkerMessage, transfer?: Transferable[]) => void;
};

function assertNotCancelled(requestId: string): void {
  if (cancelledRequestIds.has(requestId)) {
    throw new DOMException('Cancelled by user', 'AbortError');
  }
}

workerScope.onmessage = async (event: MessageEvent<FoxProZipWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'CANCEL_REQUEST') {
    cancelledRequestIds.add(msg.requestId);
    return;
  }

  const { requestId } = msg;
  try {
    if (msg.type === 'SLICE_AND_HASH_CHUNK') {
      assertNotCancelled(requestId);
      const sliceBuf = await msg.file.slice(msg.offset, msg.end).arrayBuffer();
      assertNotCancelled(requestId);
      const chunkSha256 = await computeBytesSha256Hex(new Uint8Array(sliceBuf));
      assertNotCancelled(requestId);
      workerScope.postMessage(
        {
          type: 'chunk_slice_result',
          requestId,
          ok: true,
          buffer: sliceBuf,
          chunkSha256,
        },
        [sliceBuf]
      );
      return;
    }

    if (msg.type === 'COMPUTE_FILE_SHA256') {
      const chunkBytes = Math.max(1024 * 1024, msg.chunkBytes || FOXPRO_RAW_CHUNK_BYTES);
      const totalBytes = msg.file.size || 0;
      const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkBytes));
      const hasher = new StreamingSha256();
      let offset = 0;
      let chunkIndex = 0;

      while (offset < totalBytes) {
        assertNotCancelled(requestId);
        chunkIndex += 1;
        const end = Math.min(totalBytes, offset + chunkBytes);
        const ab = await msg.file.slice(offset, end).arrayBuffer();
        hasher.update(new Uint8Array(ab));
        offset = end;
        workerScope.postMessage({
          type: 'hash_progress',
          requestId,
          hashedBytes: offset,
          totalBytes,
          chunkIndex,
          totalChunks,
        });
      }

      assertNotCancelled(requestId);
      workerScope.postMessage({
        type: 'sha256_result',
        requestId,
        ok: true,
        sha256: hasher.digestHex(),
      });
      return;
    }

    if (msg.type === 'SCAN_FOXPRO_SINGLE_PASS') {
      assertNotCancelled(requestId);
      const restoredFiles = msg.files.map((f, idx) => {
        const rp = msg.relativePaths?.[idx];
        return rp ? withRelativePathOnFile(f, rp) : f;
      });
      const unpacked = await unpackFoxproZipInputsOnce({
        files: restoredFiles,
        onProgress: (progress) => {
          workerScope.postMessage({
            type: 'scan_progress',
            requestId,
            phaseIndex: 1,
            phaseLabel: 'Phase 1/2 Unpacking Archive in Worker Batches (Single-Pass)',
            progress,
          });
        },
      });
      if (msg.clientZipSummaries && msg.clientZipSummaries.length > 0) {
        for (const cz of msg.clientZipSummaries) {
          unpacked.zipArchives.push(cz);
          unpacked.zipEntriesDiscovered += cz.totalEntries;
          unpacked.zipEntriesChecked += cz.entriesChecked;
          unpacked.batchesProcessed += cz.batchesProcessed;
        }
      }
      assertNotCancelled(requestId);

      const combinedPreRejected = [...msg.preRejectedEntries, ...unpacked.extraPreRejected];

      const pureScan = await scanUploadedFoxProFiles({
        files: unpacked.looseFiles,
        preRejectedEntries: combinedPreRejected,
        preExtractedZipMeta: unpacked,
        onProgress: (progress) => {
          workerScope.postMessage({
            type: 'scan_progress',
            requestId,
            phaseIndex: 1,
            phaseLabel: 'Phase 1/2 Inspecting DBF Structures & Memo Links (Worker)',
            progress,
          });
        },
      });
      assertNotCancelled(requestId);

      const semanticRes = await autoCollectOldDataFiles({
        files: unpacked.looseFiles,
        activeFy: msg.activeFy,
        forcedTargetFy: msg.forcedTargetFy,
        kurvfpMode: Boolean(msg.forcedTargetFy),
        bankAccountName: msg.bankAccountName,
        ownerUid: msg.ownerUid,
        branchCode: msg.branchCode,
        staffCode: msg.staffCode,
        existingInvoices: msg.existingInvoices,
        existingParties: msg.existingParties,
        existingVehicles: msg.existingVehicles,
        existingDrivers: msg.existingDrivers,
        existingConsignments: msg.existingConsignments,
        existingLorryHires: msg.existingLorryHires,
        existingTransactions: msg.existingTransactions,
        preRejectedEntries: combinedPreRejected,
        previewOnly: true,
        onZipProgress: (progress) => {
          workerScope.postMessage({
            type: 'scan_progress',
            requestId,
            phaseIndex: 2,
            phaseLabel: 'Phase 2/2 Verifying Field Mapping & Read-Only Dry-Run (Worker)',
            progress,
          });
        },
      });
      assertNotCancelled(requestId);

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

      workerScope.postMessage({
        type: 'scan_result',
        requestId,
        ok: true,
        pureScan,
        semanticRes,
      });
    }
  } catch (err) {
    const isCancel =
      cancelledRequestIds.has(requestId) ||
      (err instanceof DOMException && err.name === 'AbortError');
    cancelledRequestIds.delete(requestId);
    workerScope.postMessage({
      type: 'error',
      requestId,
      ok: false,
      cancelled: isCancel,
      error: isCancel
        ? 'Operation cancelled by user.'
        : err instanceof Error
        ? err.message
        : 'FoxPro ZIP worker error.',
    });
  }
};
