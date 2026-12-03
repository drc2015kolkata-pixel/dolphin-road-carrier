import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Cloud,
  CloudUpload,
  FileText,
  ImagePlus,
  Loader2,
  RotateCw,
  ScanLine,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { CompanySettings, Invoice } from '../types/erp';
import { upsertDocument } from '../lib/firestoreStore';
import { formatDateDDMMYYYY, formatINR, todayISO } from '../lib/formatters';
import { applyScanner300DpiAutoCropAndFilter, ScannerFilterMode } from '../lib/usbScannerWatch';
import { rotateDataUrlDegrees } from '../lib/ocrEngine';
import {
  addDaysToIso,
  compressBillReceivedDataUrl,
  fileToPreviewImageDataUrl,
  runBillReceivedStampOcr,
} from '../lib/billReceivedEngine';
import {
  downloadDriveMediaBlob,
  DriveCloudMediaItem,
  listDriveCloudMediaFiles,
  uploadBillReceivedCopyToDrive,
} from '../lib/driveBackup';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';

type UploadSourceMode = 'camera' | 'gallery' | 'drive';

interface BillReceivedUploadModalProps {
  invoice: Invoice | null;
  company: CompanySettings;
  driveAccessToken: string | null;
  connectedEmail?: string | null;
  activeFy: string;
  onConnectDrive?: () => Promise<void>;
  onClose: () => void;
  onSaved?: (updatedInvoice: Invoice) => void;
}

export const BillReceivedUploadModal: React.FC<BillReceivedUploadModalProps> = ({
  invoice,
  driveAccessToken,
  connectedEmail,
  activeFy,
  onConnectDrive,
  onClose,
  onSaved,
}) => {
  const [sourceTab, setSourceTab] = useState<UploadSourceMode>('gallery');
  const [rawImageUrl, setRawImageUrl] = useState<string>('');
  const [processedImageUrl, setProcessedImageUrl] = useState<string>('');
  const [filterMode, setFilterMode] = useState<ScannerFilterMode>('magic_color');
  const [fileName, setFileName] = useState<string>('');
  const [sizeKB, setSizeKB] = useState<number>(0);

  const [billReceivedDate, setBillReceivedDate] = useState<string>(todayISO());
  const [stampText, setStampText] = useState<string>('');
  const [detectedBillNo, setDetectedBillNo] = useState<string>('');
  const [ocrStatus, setOcrStatus] = useState<string>('');
  const [runningOcr, setRunningOcr] = useState(false);
  const [processingImg, setProcessingImg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<'Camera' | 'Gallery' | 'Google Drive'>('Gallery');

  // Camera Scanner state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraInputRef = useRef<HTMLInputElement | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraErr, setCameraErr] = useState<string | null>(null);

  // Google Drive / Photos Picker state
  const [driveItems, setDriveItems] = useState<DriveCloudMediaItem[]>([]);
  const [driveQuery, setDriveQuery] = useState('');
  const [loadingDrive, setLoadingDrive] = useState(false);

  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!invoice) return;
    const extra = (invoice.extra_data || {}) as Record<string, unknown>;
    const existingImg = String(
      invoice.billReceivedImageDataUrl || extra.billReceivedImageDataUrl || ''
    );
    const existingDate = String(
      invoice.billReceivedDate || extra.billReceivedDate || ''
    );
    const existingStamp = String(
      invoice.billReceivedStampText || extra.billReceivedStampText || ''
    );
    const existingFile = String(
      invoice.billReceivedFileName || extra.billReceivedFileName || ''
    );

    setRawImageUrl(existingImg);
    setProcessedImageUrl(existingImg);
    setFileName(existingFile);
    setSizeKB(
      existingImg ? Math.max(1, Math.round(((existingImg.length * 3) / 4) / 1024)) : 0
    );
    setBillReceivedDate(existingDate || todayISO());
    setStampText(existingStamp);
    setDetectedBillNo(invoice.invoiceNo || '');
    setOcrStatus(existingImg ? 'Loaded saved acknowledgement copy.' : '');
    setErrorMsg(null);

    return () => {
      stopCameraStream();
    };
  }, [invoice]);

  useEffect(() => {
    if (sourceTab !== 'camera') {
      stopCameraStream();
    }
  }, [sourceTab]);

  if (!invoice) return null;

  const creditDays = Math.max(0, Number(invoice.creditDays || 15));
  const computedDueDate = billReceivedDate ? addDaysToIso(billReceivedDate, creditDays) : '';

  const enhanceAndRunOcr = async (
    baseDataUrl: string,
    mode: ScannerFilterMode,
    srcLabel: 'Camera' | 'Gallery' | 'Google Drive',
    autoRunOcr = true
  ) => {
    setProcessingImg(true);
    setErrorMsg(null);
    setSelectedSource(srcLabel);
    try {
      const cropped = await applyScanner300DpiAutoCropAndFilter(baseDataUrl, mode, 1600);
      const compressed = await compressBillReceivedDataUrl(cropped.dataUrl, 1500, 210_000);
      setProcessedImageUrl(compressed.dataUrl);
      setSizeKB(compressed.sizeKB);

      if (autoRunOcr) {
        setRunningOcr(true);
        setOcrStatus('Scanning stamped date & receipt acknowledgement via OCR...');
        try {
          const ocr = await runBillReceivedStampOcr(cropped.dataUrl, invoice.invoiceNo);
          if (ocr.billReceivedDate) setBillReceivedDate(ocr.billReceivedDate);
          if (ocr.stampText) setStampText(ocr.stampText);
          if (ocr.detectedBillNo) setDetectedBillNo(ocr.detectedBillNo);
          setOcrStatus(ocr.confidenceNote);
        } catch {
          setOcrStatus('OCR scan completed with partial read — verify date below.');
        } finally {
          setRunningOcr(false);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to enhance document image.');
    } finally {
      setProcessingImg(false);
    }
  };

  const handleStartCamera = async () => {
    setCameraErr(null);
    stopCameraStream();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraErr('Webcam not supported in this browser — tap "Mobile Camera Capture" below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch (err) {
      setCameraErr(
        err instanceof Error
          ? `${err.message} — Use "Mobile Camera Capture" or Gallery upload.`
          : 'Camera permission blocked.'
      );
    }
  };

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const snapUrl = canvas.toDataURL('image/jpeg', 0.92);
    stopCameraStream();
    const safeFileName = `${String(invoice.invoiceNo || 'BILL').replace(/[^a-z0-9_-]+/gi, '_')}_CAM_${todayISO()}.jpg`;
    setRawImageUrl(snapUrl);
    setFileName(safeFileName);
    await enhanceAndRunOcr(snapUrl, filterMode, 'Camera', true);
  };

  const handleLocalFileSelected = async (
    file: File | undefined,
    srcLabel: 'Camera' | 'Gallery'
  ) => {
    if (!file) return;
    setErrorMsg(null);
    setProcessingImg(true);
    try {
      const previewUrl = await fileToPreviewImageDataUrl(file);
      setRawImageUrl(previewUrl);
      setFileName(file.name);
      await enhanceAndRunOcr(previewUrl, filterMode, srcLabel, true);
    } catch (err) {
      setProcessingImg(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read selected file.');
    }
  };

  const handleLoadDriveMedia = async (searchText = driveQuery) => {
    if (!driveAccessToken) return;
    setLoadingDrive(true);
    setErrorMsg(null);
    try {
      const items = await listDriveCloudMediaFiles(driveAccessToken, searchText);
      setDriveItems(items);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch Google Drive media.');
    } finally {
      setLoadingDrive(false);
    }
  };

  const handlePickDriveItem = async (item: DriveCloudMediaItem) => {
    if (!driveAccessToken) return;
    setProcessingImg(true);
    setErrorMsg(null);
    try {
      const blob = await downloadDriveMediaBlob(driveAccessToken, item.id);
      const wrappedFile = new File([blob], item.name, { type: item.mimeType || blob.type });
      const previewUrl = await fileToPreviewImageDataUrl(wrappedFile);
      setRawImageUrl(previewUrl);
      setFileName(item.name);
      await enhanceAndRunOcr(previewUrl, filterMode, 'Google Drive', true);
    } catch (err) {
      setProcessingImg(false);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load file from Google Drive.');
    }
  };

  const handleRotatePreview = async () => {
    const base = processedImageUrl || rawImageUrl;
    if (!base) return;
    setProcessingImg(true);
    try {
      const rotatedRes = await rotateDataUrlDegrees(base, 90);
      const rotated = rotatedRes.dataUrl;
      const compressed = await compressBillReceivedDataUrl(rotated, 1500, 210_000);
      setRawImageUrl(rotated);
      setProcessedImageUrl(compressed.dataUrl);
      setSizeKB(compressed.sizeKB);
    } finally {
      setProcessingImg(false);
    }
  };

  const handleReRunOcr = async () => {
    const target = processedImageUrl || rawImageUrl;
    if (!target) return;
    setRunningOcr(true);
    setOcrStatus('Re-scanning stamped bill acknowledgement via OCR...');
    try {
      const ocr = await runBillReceivedStampOcr(target, invoice.invoiceNo);
      if (ocr.billReceivedDate) setBillReceivedDate(ocr.billReceivedDate);
      if (ocr.stampText) setStampText(ocr.stampText);
      if (ocr.detectedBillNo) setDetectedBillNo(ocr.detectedBillNo);
      setOcrStatus(ocr.confidenceNote);
    } catch {
      setOcrStatus('OCR scan finished — confirm Bill Received Date manually.');
    } finally {
      setRunningOcr(false);
    }
  };

  const handleSaveAcknowledgement = async () => {
    if (!billReceivedDate) {
      setErrorMsg('Please enter the Bill Received Date (Stamped Date).');
      playAlertBeep();
      return;
    }
    const finalDataUrl = processedImageUrl || rawImageUrl;
    if (!finalDataUrl) {
      setErrorMsg('Please capture or upload a signed/stamped Bill Received Copy first.');
      playAlertBeep();
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      let driveFileId = invoice.billReceivedDriveFileId || '';
      if (driveAccessToken) {
        try {
          const uploaded = await uploadBillReceivedCopyToDrive({
            accessToken: driveAccessToken,
            fy: invoice.financialYear || activeFy,
            partyName: invoice.partyName,
            invoiceNo: invoice.invoiceNo,
            dataUrl: finalDataUrl,
            fileName:
              fileName ||
              `${String(invoice.invoiceNo || 'BILL').replace(/[^a-z0-9_-]+/gi, '_')}_RECEIVED.jpg`,
            connectedEmail,
          });
          driveFileId = uploaded.id;
        } catch {
          // Keep offline/local save resilient even if Drive upload fails transiently
        }
      }

      const nowIso = new Date().toISOString();
      const nextDueDate = computedDueDate || invoice.dueDate || '';
      const existingExtra = (invoice.extra_data || {}) as Record<string, unknown>;
      const patch = {
        billReceivedStatus: 'Received (Signed)' as const,
        billReceivedDate,
        billReceivedStampText: stampText.trim().slice(0, 250),
        billReceivedFileName: (fileName || `${invoice.invoiceNo}_RECEIVED.jpg`).slice(0, 140),
        billReceivedDriveFileId: driveFileId,
        billReceivedImageDataUrl: finalDataUrl,
        billReceivedSource: selectedSource,
        billReceivedUpdatedAt: nowIso,
        dueDate: nextDueDate,
        extra_data: {
          ...existingExtra,
          billReceivedStatus: 'Received (Signed)',
          billReceivedDate,
          billReceivedStampText: stampText.trim().slice(0, 250),
          billReceivedSource: selectedSource,
          creditDueCalculatedFrom: 'Bill Received Date',
        },
        updatedAt: Date.now(),
      };

      await upsertDocument('invoices', invoice.id, patch, false);
      playVerifiedBeep();
      onSaved?.({ ...invoice, ...patch });
      onClose();
    } catch (err) {
      playAlertBeep();
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Bill Received acknowledgement.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-2 sm:p-4">
      <div className="w-full max-w-4xl max-h-[94vh] bg-white rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white px-4 py-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold truncate flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-amber-300 shrink-0" />
              <span>Upload Received Copy / POD · Bill {invoice.invoiceNo}</span>
            </h3>
            <p className="text-[11px] text-blue-100 truncate">
              {invoice.partyName} · Bill Dt: {formatDateDDMMYYYY(invoice.invoiceDate)} · Rs.{' '}
              {formatINR(invoice.grandTotal || 0)} · Credit: {creditDays}d from Received Date
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCameraStream();
              onClose();
            }}
            className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            aria-label="Close Upload Modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-4 text-xs">
          {/* Source Switcher */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setSourceTab('camera')}
              className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg border font-bold cursor-pointer ${
                sourceTab === 'camera'
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                  : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <Camera className="w-4 h-4" />
              <span>Live Camera Scanner</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceTab('gallery')}
              className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg border font-bold cursor-pointer ${
                sourceTab === 'gallery'
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                  : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <ImagePlus className="w-4 h-4" />
              <span>Gallery / PDF Picker</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceTab('drive');
                if (driveAccessToken && driveItems.length === 0) {
                  void handleLoadDriveMedia();
                }
              }}
              className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg border font-bold cursor-pointer ${
                sourceTab === 'drive'
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                  : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <Cloud className="w-4 h-4" />
              <span>Google Drive / Photos</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Left Source Panel + Preview */}
            <div className="space-y-3">
              {sourceTab === 'camera' && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      Auto-Crop Document Camera Scanner
                    </span>
                    <div className="flex items-center gap-1.5">
                      {!cameraActive ? (
                        <button
                          type="button"
                          onClick={() => void handleStartCamera()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          Start Live Camera
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleCaptureFrame()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold cursor-pointer"
                        >
                          <ScanLine className="w-3.5 h-3.5" />
                          Capture &amp; Auto-Crop
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => mobileCameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                      >
                        Mobile Camera Capture
                      </button>
                    </div>
                  </div>
                  <input
                    ref={mobileCameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      void handleLocalFileSelected(e.target.files?.[0], 'Camera');
                      e.target.value = '';
                    }}
                  />
                  {cameraErr && (
                    <p className="text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                      {cameraErr}
                    </p>
                  )}
                  {cameraActive && (
                    <div className="relative rounded-lg overflow-hidden bg-black border border-slate-300">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full max-h-64 object-contain"
                      />
                    </div>
                  )}
                </div>
              )}

              {sourceTab === 'gallery' && (
                <div className="p-3 rounded-lg bg-blue-50/60 border border-blue-200 space-y-2">
                  <div className="font-bold text-blue-950">
                    Select Stamped Bill Photo or Scanned PDF (WhatsApp / Gallery / PC)
                  </div>
                  <input
                    ref={galleryInputRef}
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      void handleLocalFileSelected(e.target.files?.[0], 'Gallery');
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => galleryInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 border-dashed border-blue-400 bg-white hover:bg-blue-50 text-blue-900 font-extrabold cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Choose Photo (JPG/PNG) or PDF File</span>
                  </button>
                </div>
              )}

              {sourceTab === 'drive' && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                  {!driveAccessToken ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-700 font-semibold">
                        Connect Google Drive / Photos account to pick cloud receipt scans.
                      </span>
                      {onConnectDrive && (
                        <button
                          type="button"
                          onClick={() => void onConnectDrive()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold cursor-pointer"
                        >
                          <CloudUpload className="w-3.5 h-3.5" />
                          Connect Google Drive
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                          <input
                            type="text"
                            value={driveQuery}
                            onChange={(e) => setDriveQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleLoadDriveMedia(driveQuery);
                              }
                            }}
                            placeholder="Search Drive photos / PDFs..."
                            className="w-full pl-8 pr-2.5 py-1.5 rounded border border-slate-300 bg-white"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={loadingDrive}
                          onClick={() => void handleLoadDriveMedia(driveQuery)}
                          className="px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer disabled:opacity-60"
                        >
                          {loadingDrive ? 'Loading...' : 'Fetch'}
                        </button>
                      </div>
                      <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 bg-white rounded border border-slate-200">
                        {driveItems.length === 0 ? (
                          <div className="p-3 text-center text-slate-500">
                            {loadingDrive
                              ? 'Loading Google Drive media...'
                              : 'No matching images or PDFs found in Drive.'}
                          </div>
                        ) : (
                          driveItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => void handlePickDriveItem(item)}
                              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-blue-50 cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                                <span className="truncate font-semibold text-slate-800">
                                  {item.name}
                                </span>
                              </div>
                              <span className="text-[10px] font-mono-num text-slate-500 shrink-0">
                                {item.size ? `${Math.max(1, Math.round(Number(item.size) / 1024))} KB` : ''}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Optimized Preview Box */}
              <div className="p-3 rounded-lg bg-slate-100 border border-slate-300 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    Optimized Document Preview {sizeKB > 0 ? `(${sizeKB} KB)` : ''}
                  </span>
                  {rawImageUrl && (
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={processingImg}
                        onClick={() => {
                          setFilterMode('magic_color');
                          void enhanceAndRunOcr(rawImageUrl, 'magic_color', selectedSource, false);
                        }}
                        className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
                          filterMode === 'magic_color'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-white border border-slate-300 text-slate-700'
                        }`}
                      >
                        Magic Color
                      </button>
                      <button
                        type="button"
                        disabled={processingImg}
                        onClick={() => {
                          setFilterMode('bw_sharp');
                          void enhanceAndRunOcr(rawImageUrl, 'bw_sharp', selectedSource, false);
                        }}
                        className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
                          filterMode === 'bw_sharp'
                            ? 'bg-slate-800 text-white'
                            : 'bg-white border border-slate-300 text-slate-700'
                        }`}
                      >
                        B&amp;W Crisp
                      </button>
                      <button
                        type="button"
                        disabled={processingImg}
                        onClick={() => void handleRotatePreview()}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-[10px] font-bold cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" />
                        90°
                      </button>
                    </div>
                  )}
                </div>

                {processingImg ? (
                  <div className="h-56 flex flex-col items-center justify-center gap-2 text-blue-900 font-bold bg-white rounded border border-slate-200">
                    <Loader2 className="w-6 h-6 animate-spin" />
                    <span>Auto-Cropping &amp; Optimizing Stamped Copy...</span>
                  </div>
                ) : processedImageUrl ? (
                  <img
                    src={processedImageUrl}
                    alt="Bill Received Copy Preview"
                    className="w-full max-h-72 object-contain rounded border border-slate-300 bg-white"
                  />
                ) : (
                  <div className="h-56 flex flex-col items-center justify-center gap-1.5 text-slate-500 bg-white rounded border border-dashed border-slate-300">
                    <ScanLine className="w-8 h-8 text-slate-400" />
                    <span className="font-semibold">
                      Scan via Camera, Gallery/PDF, or Google Drive to preview
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Right OCR Extraction & Manual Override Panel */}
            <div className="space-y-3">
              <div className="p-3.5 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-emerald-700" />
                    <span>Smart Stamp &amp; Received Date Extraction</span>
                  </span>
                  {(processedImageUrl || rawImageUrl) && (
                    <button
                      type="button"
                      disabled={runningOcr}
                      onClick={() => void handleReRunOcr()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold cursor-pointer disabled:opacity-60"
                    >
                      {runningOcr ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ScanLine className="w-3 h-3" />
                      )}
                      <span>{runningOcr ? 'Scanning OCR...' : 'Re-Run OCR'}</span>
                    </button>
                  )}
                </div>

                {ocrStatus && (
                  <div className="px-2.5 py-1.5 rounded bg-white border border-emerald-200 text-[11px] font-semibold text-emerald-900">
                    {ocrStatus}
                  </div>
                )}

                <div>
                  <label className="block font-bold text-slate-800 mb-1">
                    Bill Received Date (Stamped Acknowledgement Date) *
                  </label>
                  <input
                    type="date"
                    value={billReceivedDate}
                    onChange={(e) => setBillReceivedDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border-2 border-emerald-400 bg-white font-mono-num font-bold text-slate-900"
                  />
                  <p className="text-[10px] text-emerald-900 mt-1 font-semibold">
                    Credit Due Date is calculated strictly from this Received Date (+{creditDays} days).
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 p-2.5 rounded-lg bg-white border border-emerald-200">
                  <div>
                    <div className="text-[10px] font-semibold text-slate-500">Bill Invoice Date</div>
                    <div className="font-mono-num font-bold text-slate-800">
                      {formatDateDDMMYYYY(invoice.invoiceDate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold text-emerald-700">
                      Calculated Due Date (+{creditDays}d)
                    </div>
                    <div className="font-mono-num font-extrabold text-emerald-900">
                      {computedDueDate ? formatDateDDMMYYYY(computedDueDate) : '-'}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-800 mb-1">
                    Detected Bill No (Reference Check)
                  </label>
                  <input
                    type="text"
                    value={detectedBillNo}
                    onChange={(e) => setDetectedBillNo(e.target.value.toUpperCase())}
                    placeholder={invoice.invoiceNo}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-800 mb-1">
                    Extracted Stamp / Gate Entry / Signatory Text
                  </label>
                  <textarea
                    rows={3}
                    value={stampText}
                    onChange={(e) => setStampText(e.target.value)}
                    placeholder="e.g. Received with Seal & Sign - Accounts Dept"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                  />
                </div>

                <div className="text-[11px] text-slate-600 flex items-center justify-between pt-1">
                  <span>Source: <strong>{selectedSource}</strong></span>
                  <span>
                    Drive Sync:{' '}
                    <strong className={driveAccessToken ? 'text-emerald-700' : 'text-amber-700'}>
                      {driveAccessToken ? 'Auto-Sync Ready' : 'Local/Firestore (Connect Drive optional)'}
                    </strong>
                  </span>
                </div>
              </div>

              {errorMsg && (
                <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-300 text-red-900 font-bold text-[11px]">
                  {errorMsg}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              stopCameraStream();
              onClose();
            }}
            className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || processingImg || !(processedImageUrl || rawImageUrl)}
            onClick={() => void handleSaveAcknowledgement()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{saving ? 'Saving & Syncing...' : 'Save Received Copy & Update Credit Due Date'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
