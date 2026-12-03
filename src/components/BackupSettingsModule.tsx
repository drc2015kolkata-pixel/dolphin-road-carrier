import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  Bot,
  Building2,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Copy,
  Cpu,
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderArchive,
  FolderOpen,
  ImagePlus,
  KeyRound,
  Landmark,
  ListChecks,
  Lock,
  Mail,
  MessageSquare,
  MonitorDown,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Wrench,
} from 'lucide-react';
import {
  AnyDriveFolderName,
  BankReceiptRecord,
  BRANCH_OPTIONS,
  CompanyBankAccount,
  CompanyBranchOffice,
  CompanySettings,
  ConsignmentNote,
  Declaration194C,
  Driver,
  FyOpeningBalanceEntry,
  Invoice,
  LogisticsDocket,
  LogisticsDriver,
  LogisticsInvoice,
  LogisticsLedgerEntry,
  LogisticsManifest,
  LogisticsParty,
  LogisticsVehicle,
  LorryHire,
  Party,
  PermissionKey,
  Quotation,
  StaffAccount,
  StaffCommissionEntry,
  StaffRole,
  TransactionRecord,
  Vehicle,
  getLogisticsDivisionFromId,
} from '../types/erp';
import {
  cleanOldAndJunkDriveFiles,
  downloadDailyVaultSnapshotFromDrive,
  downloadIsolatedBusinessFileFromDrive,
  downloadMasterBackupFromDrive,
  DriveFileSummary,
  exportWindowsAndAndroidAppPackagesToDrive,
  getDailySnapshotFileName,
  getIsolatedDriveFileNames,
  INSTALLER_VAULT_FOLDER,
  listAppDataBackupFiles,
  listDriveBackupFiles,
  overwriteProjectReportInDrive,
  PROJECT_REPORT_DRIVE_FILENAME,
  PROJECT_REPORT_DRIVE_FOLDER,
  restoreStructuredDriveHierarchyBackup,
  runDailyDrive8FileCleanup,
  sealBackupPayloadWithSha256,
  STRUCTURED_DRIVE_FOLDERS,
  syncStructuredDriveHierarchyBackup,
  unionMergeBackupBundles,
  uploadAppDataJsonSnapshot,
  uploadBlueprintPdfToDrive,
  uploadDailyVaultSnapshotToDrive,
  uploadIsolatedBusinessBackupsToDrive,
  uploadMasterBackupToDrive,
  verifyBackupPayloadSha256,
} from '../lib/driveBackup';
import {
  BACKUP_ISOLATED_DRIVE_EMAIL,
  DRIVE_APPDATA_SCOPE,
  getOAuthDomainStatus,
  isAuthorizedBackupDriveEmail,
  MASTER_ADMIN_EMAIL,
  OFFICIAL_PARTY_EMAIL,
  VERCEL_APP_DOMAIN,
} from '../lib/firebase';
import {
  AutoCollectedOldDataResult,
  autoCollectOldDataFiles,
  DbfVerificationSummary,
  deleteUnusedScratchFilesFromIdb,
  extractBillingPartiesFromDbfTables,
  isFoxProProgramOrIndexFile,
  isScratchFoxProFileName,
  loadRawDbfArchiveFromIdb,
  RawDbfTableDump,
  scanUnusedScratchFilesInIdb,
  UnusedScratchFileEntry,
} from '../lib/foxproDbfImport';
import {
  analyzeAndSeparateMisclassifiedParties,
  cleanAndDeduplicateDrivers,
  cleanAndDeduplicateVehicles,
  restoreHeadPartiesToBillingCustomers,
} from '../lib/partySeparation';
import { autoSortAllDbfDataToExactRoles } from '../lib/dbfRoleAutoSort';
import {
  AI_DOCTOR_15DAY_KEY,
  AI_DOCTOR_24H_CLEANER_KEY,
  AI_DOCTOR_30DAY_KEY,
  AiDoctorReport,
  clearRuntimeErrorLogs,
  DailyErrorCleanerReport,
  getLast24HourCleanerTimestamp,
  getLast90DayMaintenanceTimestamp,
  getRuntimeErrorLogs,
  getStoredAdminPin,
  loadSaved24HourCleanerReport,
  loadSavedAiDoctorReport,
  runSystemAutoFixAndClean,
  saveAdminPin,
  verifyAdminPin,
} from '../lib/selfHealing';
import {
  APP_REPORT_BUILD_SIGNATURE,
  generateProjectReportAiBlueprint,
  generateProjectReportBookPDF,
  generateProjectReportMarkdown,
  ProjectReportContext,
} from '../lib/projectReportEngine';
import {
  buildEmailShareHref,
  buildWhatsAppShareHref,
  sharePdfDirect,
  triggerExternalShareLink,
} from '../lib/shareUtils';
import {
  bulkRemoveDocuments,
  bulkUpsertDocuments,
  clearAllErpDataCleanSlate,
  CustomAuthSession,
  forceTwoWaySyncAndMerge,
  loadSavedErpSession,
  removeDocument,
  restoreErpBackupBundle,
  restoreLogisticsBackupBundle,
  saveSettingsDocument,
  setMasterSystemEnabled,
  updateMasterAdminCredentials,
  upsertDocument,
  WIPEABLE_ERP_COLLECTIONS,
} from '../lib/firestoreStore';
import { runLegacyDataRepairAndMigration } from '../lib/legacyDataMigration';
import {
  authorizeCurrentDeviceWithPinAndOtp,
  AuthorizedHardwareDevice,
  DeviceTrustCheckResult,
  getActiveTwoFactorOtpChallenge,
  getAuthorizedHardwareDevices,
  hasLiveCompanyData,
  isBackupVaultUnlocked,
  issueTwoFactorOtpChallenge,
  lockBackupVault,
  MASTER_ADMIN_PROTECTED_EMAIL,
  revokeAuthorizedHardwareDevice,
  TwoFactorOtpChallenge,
  unlockBackupVaultWithPinAndOtp,
} from '../lib/securityShield';
import {
  isBlockedDangerousFileName,
  validateIndianGstin,
  validateSafeUploadFile,
} from '../lib/gstinValidator';
import {
  downloadPdfDirect,
  generateAppFormatBlueprintPDF,
  GeneratedPdfResult,
} from '../lib/pdfEngine';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';
import { GstinInputField } from './GstinInputField';
import {
  computeFyClosingBalances,
  downloadSampleImportTemplate,
  ImportEntityType,
  parseExcelOrCsvFile,
} from '../lib/excelImport';
import {
  checkForUpdatesNow,
  getVersionStatus,
  subscribeVersionStatus,
  VersionStatusInfo,
} from '../lib/versionSync';
import {
  addDropdownItem,
  deleteDropdownItem,
  DropdownCategoryKey,
  editDropdownItem,
  getEffectiveCreditDayPresets,
  getEffectiveDistrictsForState,
  getEffectiveDropdownList,
  resetDropdownCategory,
  updateCreditDayPresets,
  upsertDistrictItem,
} from '../lib/dropdownMasterStore';
import { formatINR, makeSafeDocId, normalizeFyLabel, PRECREATED_FYS, todayISO } from '../lib/formatters';
import { DEFAULT_BHOLE_BABA_IMAGE, DEFAULT_KHATU_SHYAM_IMAGE } from '../lib/sacredDefaults';
import { useDebouncedValue } from '../hooks/useDebounce';
import { PaginatedDataTable, TableColumn } from './PaginatedDataTable';
import { SearchableSelect } from './SearchableSelect';
import { PdfStoreVaultPanel } from './PdfStoreVaultPanel';
import { SeparateFilesVaultSection } from './SeparateFilesVaultSection';
import { exportPortableCsvPackZip } from '../lib/indestructibleStorage';

interface BackupSettingsModuleProps {
  mode: 'backup' | 'settings';
  ownerUid: string;
  isMasterAdmin: boolean;
  adminUserId: string;
  activeFy: string;
  connectedEmail: string | null;
  driveAccessToken: string | null;
  company: CompanySettings;
  hasCustomSettings: boolean;
  staffAccounts: StaffAccount[];
  activeStaffSession: StaffAccount | null;
  allData: {
    parties: Party[];
    vehicles: Vehicle[];
    drivers: Driver[];
    consignments: ConsignmentNote[];
    invoices: Invoice[];
    quotations: Quotation[];
    lorryHires: LorryHire[];
    transactions: TransactionRecord[];
    declarations: Declaration194C[];
    bankReceipts?: BankReceiptRecord[];
    staffCommissions?: StaffCommissionEntry[];
  };
  logisticsData?: {
    parties: LogisticsParty[];
    vehicles: LogisticsVehicle[];
    drivers: LogisticsDriver[];
    dockets: LogisticsDocket[];
    manifests: LogisticsManifest[];
    invoices: LogisticsInvoice[];
    ledgers: LogisticsLedgerEntry[];
  };
  autoBackupInfo?: {
    status: 'idle' | 'pending' | 'syncing' | 'synced' | 'offline_sealed' | 'error';
    lastBackedUpAt?: number;
    sha256?: string;
    snapshotName?: string;
    recordCount?: number;
    message?: string;
  };
  deviceTrust?: DeviceTrustCheckResult | null;
  aiDoctorReport?: AiDoctorReport | null;
  runningAiDoctor?: boolean;
  cleaner24hReport?: DailyErrorCleanerReport | null;
  running24hCleaner?: boolean;
  onRun24hCleaner?: () => Promise<DailyErrorCleanerReport>;
  onRunAiDoctor?: () => Promise<void>;
  onAcknowledgeNewDevice?: () => void;
  onManualSyncNow?: () => Promise<void>;
  onSwitchGmail: () => Promise<void>;
  onSwitchStaffSession: (staff: StaffAccount | null) => void;
  onUpdateAdminSession: (session: CustomAuthSession) => void;
  onSelectFy: (fy: string) => void;
  onPreviewPdf?: (pdf: GeneratedPdfResult, folder: AnyDriveFolderName) => void;
  isInstallable?: boolean;
  isInstalled?: boolean;
  onTriggerInstall?: () => Promise<void> | void;
  onOpenAutoVoucher?: () => void;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

const ALL_PERMISSIONS: Array<{ key: PermissionKey; label: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'master', label: 'Master' },
  { key: 'lr', label: 'LR / CN' },
  { key: 'billing', label: 'Billing & 194C' },
  { key: 'lorryHire', label: 'Lorry Hire / POD' },
  { key: 'accounts', label: 'Accounts' },
  { key: 'reports', label: 'Reports' },
  { key: 'mis', label: 'MIS' },
  { key: 'backup', label: 'Drive Backup' },
  { key: 'settings', label: 'Settings' },
];

const BackupSettingsModuleInner: React.FC<BackupSettingsModuleProps> = ({
  mode,
  ownerUid,
  isMasterAdmin,
  adminUserId,
  activeFy,
  connectedEmail,
  driveAccessToken,
  company,
  hasCustomSettings,
  staffAccounts,
  activeStaffSession,
  allData,
  logisticsData,
  autoBackupInfo,
  deviceTrust,
  aiDoctorReport,
  runningAiDoctor = false,
  cleaner24hReport,
  running24hCleaner = false,
  onRun24hCleaner,
  onRunAiDoctor,
  onAcknowledgeNewDevice,
  onManualSyncNow,
  onSwitchGmail,
  onSwitchStaffSession,
  onUpdateAdminSession,
  onSelectFy,
  onPreviewPdf,
  isInstallable = false,
  isInstalled = false,
  onTriggerInstall,
  onOpenAutoVoucher,
  onShowConfirm,
}) => {
  const stampInputRef = useRef<HTMLInputElement | null>(null);
  const panCardInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const watermarkInputRef = useRef<HTMLInputElement | null>(null);
  const bholeBabaInputRef = useRef<HTMLInputElement | null>(null);
  const khatuShyamInputRef = useRef<HTMLInputElement | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const autoCollectFolderRef = useRef<HTMLInputElement | null>(null);
  const autoCollectFilesRef = useRef<HTMLInputElement | null>(null);
  const kurvfpFy2526Ref = useRef<HTMLInputElement | null>(null);
  const kurvfpFy2627Ref = useRef<HTMLInputElement | null>(null);
  const localJsonInputRef = useRef<HTMLInputElement | null>(null);

  const [driveStatus, setDriveStatus] = useState<string | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileSummary[]>([]);
  const [busyDrive, setBusyDrive] = useState(false);

  // Backup Vault 2FA OTP + Admin PIN Security Gate State
  const [vaultUnlocked, setVaultUnlocked] = useState<boolean>(() => isBackupVaultUnlocked());
  const [vaultPinInput, setVaultPinInput] = useState('');
  const [vaultOtpInput, setVaultOtpInput] = useState('');
  const [vaultOtpChallenge, setVaultOtpChallenge] = useState<TwoFactorOtpChallenge | null>(() =>
    getActiveTwoFactorOtpChallenge()
  );
  const [vaultGateError, setVaultGateError] = useState<string | null>(null);
  const [lastSealHex, setLastSealHex] = useState<string>('');
  const isDriveEmailAuthorized = isAuthorizedBackupDriveEmail(connectedEmail);
  const dailySnapshotName = useMemo(() => getDailySnapshotFileName(), []);

  // One-Click FoxPro (.DBF) & Bank PNB Excel Auto-Collector State
  const [autoCollectResult, setAutoCollectResult] = useState<AutoCollectedOldDataResult | null>(null);
  const [autoCollectTargetFy, setAutoCollectTargetFy] = useState<string | null>(null);
  const [autoCollecting, setAutoCollecting] = useState(false);
  const [autoCollectImporting, setAutoCollectImporting] = useState(false);
  const [idbScratchFiles, setIdbScratchFiles] = useState<UnusedScratchFileEntry[]>([]);
  const [cleaningScratch, setCleaningScratch] = useState(false);
  const [cleaningParties, setCleaningParties] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const oauthDomain = useMemo(() => getOAuthDomainStatus(), []);

  // Persisted 0-Missed DBF Verification Counter & Raw Archive Viewer
  const [dbfVerification, setDbfVerification] = useState<DbfVerificationSummary | null>(() => {
    try {
      const raw = localStorage.getItem('drc_last_dbf_verify_v1');
      return raw ? (JSON.parse(raw) as DbfVerificationSummary) : null;
    } catch {
      return null;
    }
  });
  const [rawArchiveOpen, setRawArchiveOpen] = useState(false);
  const [rawArchiveTables, setRawArchiveTables] = useState<RawDbfTableDump[]>([]);
  const [rawArchiveSelectedTable, setRawArchiveSelectedTable] = useState('');
  const [rawArchiveSearch, setRawArchiveSearch] = useState('');
  const [rawArchivePage, setRawArchivePage] = useState(1);

  // Embedded Gemini AI Doctor & Hardware Device Lock State
  const [runtimeLogCount, setRuntimeLogCount] = useState(() => getRuntimeErrorLogs().length);
  const [authorizedDevices, setAuthorizedDevices] = useState<AuthorizedHardwareDevice[]>(() =>
    getAuthorizedHardwareDevices()
  );
  const [hwPinInput, setHwPinInput] = useState('');
  const [hwOtpInput, setHwOtpInput] = useState('');
  const [hwOtpChallenge, setHwOtpChallenge] = useState<TwoFactorOtpChallenge | null>(null);
  const [hwMsg, setHwMsg] = useState<string | null>(null);

  // Master Admin ID & Password Management
  const [adminCurrentPwd, setAdminCurrentPwd] = useState('');
  const [adminNewId, setAdminNewId] = useState(adminUserId || 'admin');
  const [adminNewPwd, setAdminNewPwd] = useState('');
  const [adminSaving, setAdminSaving] = useState(false);

  // Admin PIN for 2-Second Drive Email Switch & Protected Settings
  const [drivePinModalOpen, setDrivePinModalOpen] = useState(false);
  const [drivePinInput, setDrivePinInput] = useState('');
  const [driveOtpInput, setDriveOtpInput] = useState('');
  const [driveOtpChallenge, setDriveOtpChallenge] = useState<TwoFactorOtpChallenge | null>(null);
  const [drivePinError, setDrivePinError] = useState<string | null>(null);
  const [newAdminPinInput, setNewAdminPinInput] = useState(() => getStoredAdminPin());
  const isolatedDriveNames = useMemo(() => getIsolatedDriveFileNames(activeFy), [activeFy]);

  // Live Version Sync State
  const [versionInfo, setVersionInfo] = useState<VersionStatusInfo>(() => getVersionStatus());

  // Live Self-Updating Project Report Book & 24h Cleaner UI State
  const [projectReportBusy, setProjectReportBusy] = useState(false);
  const [projectReportStatus, setProjectReportStatus] = useState<string | null>(null);
  const [projectReportErr, setProjectReportErr] = useState<string | null>(null);
  const [blueprintCopied, setBlueprintCopied] = useState(false);
  const [localCleanerReport, setLocalCleanerReport] = useState<DailyErrorCleanerReport | null>(() =>
    loadSaved24HourCleanerReport()
  );

  const effectiveCleanerReport = cleaner24hReport || localCleanerReport;

  const buildReportContext = (): ProjectReportContext => ({
    company: compState,
    activeFy,
    counts: {
      parties: allData.parties.length,
      vehicles: allData.vehicles.length,
      drivers: allData.drivers.length,
      consignments: allData.consignments.length,
      invoices: allData.invoices.length,
      lorryHires: allData.lorryHires.length,
      transactions: allData.transactions.length,
      quotations: allData.quotations.length,
      declarations: allData.declarations.length,
      bankReceipts: allData.bankReceipts?.length || 0,
      logisticsDockets: logisticsData?.dockets?.length || 0,
      logisticsInvoices: logisticsData?.invoices?.length || 0,
    },
    aiDoctorReport: aiDoctorReport || loadSavedAiDoctorReport(),
    last24hCleanerReport: effectiveCleanerReport,
    appOrigin: typeof window !== 'undefined' ? window.location.origin : undefined,
  });

  const handleSyncDownloadProjectReport = async () => {
    setProjectReportBusy(true);
    setProjectReportErr(null);
    setProjectReportStatus(null);
    try {
      const ctx = buildReportContext();
      const pdf = await generateProjectReportBookPDF(ctx);
      const md = generateProjectReportMarkdown(ctx);

      if (onPreviewPdf) {
        onPreviewPdf(pdf, 'Reports_Ledgers');
      } else {
        downloadPdfDirect(pdf);
      }

      // Download Markdown companion copy as well for offline reading
      const mdBlob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const mdUrl = URL.createObjectURL(mdBlob);
      const a = document.createElement('a');
      a.href = mdUrl;
      a.download = 'Project Report.md';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(mdUrl), 3000);

      if (driveAccessToken && isDriveEmailAuthorized) {
        const driveRes = await overwriteProjectReportInDrive({
          accessToken: driveAccessToken,
          pdfBlob: pdf.blob,
          markdownContent: md,
          connectedEmail,
        });
        try {
          localStorage.setItem('drc_project_report_build_synced_v1', APP_REPORT_BUILD_SIGNATURE);
        } catch {
          // Ignore
        }
        setProjectReportStatus(
          `Synced & overwrote ${PROJECT_REPORT_DRIVE_FOLDER}/${driveRes.pdfFileName} (${pdf.sizeKB} KB) + Project Report.md cleanly on Google Drive.`
        );
      } else {
        setProjectReportStatus(
          `Generated & downloaded Project Report.pdf (${pdf.sizeKB} KB) + Project Report.md. Connect Google Drive to sync ${PROJECT_REPORT_DRIVE_FOLDER}/${PROJECT_REPORT_DRIVE_FILENAME}.`
        );
      }
      playVerifiedBeep();
    } catch (err) {
      playAlertBeep();
      setProjectReportErr(
        err instanceof Error ? err.message : 'Failed to generate Project Report Book.'
      );
    } finally {
      setProjectReportBusy(false);
    }
  };

  const handleCopyAiBlueprint = async () => {
    setProjectReportErr(null);
    try {
      const { masterPromptText } = generateProjectReportAiBlueprint(buildReportContext());
      await navigator.clipboard.writeText(masterPromptText);
      setBlueprintCopied(true);
      setProjectReportStatus(
        'Copied structured AI-Ready Master Blueprint (JSON + Recreation Prompt) to clipboard!'
      );
      playVerifiedBeep();
      window.setTimeout(() => setBlueprintCopied(false), 3000);
    } catch (err) {
      playAlertBeep();
      setProjectReportErr(
        err instanceof Error ? err.message : 'Clipboard copy blocked by browser permissions.'
      );
    }
  };

  const handleShareProjectReport = async (channel: 'system' | 'whatsapp' | 'email') => {
    setProjectReportBusy(true);
    setProjectReportErr(null);
    try {
      const ctx = buildReportContext();
      const pdf = await generateProjectReportBookPDF(ctx);
      if (channel === 'system') {
        const res = await sharePdfDirect({
          pdf,
          channel: 'whatsapp',
          company: compState,
          docLabel: 'Project Report Book',
          docNo: APP_REPORT_BUILD_SIGNATURE,
          partyName: compState.companyName,
        });
        setProjectReportStatus(res.message);
      } else if (channel === 'whatsapp') {
        downloadPdfDirect(pdf);
        const msg = `${compState.companyName} — Live Project Report Book (EN + BN, Build ${APP_REPORT_BUILD_SIGNATURE}). PDF downloaded & ready to attach.`;
        triggerExternalShareLink(buildWhatsAppShareHref({ message: msg }));
        setProjectReportStatus('Project Report.pdf downloaded & WhatsApp composer opened.');
      } else {
        downloadPdfDirect(pdf);
        const subject = `${compState.companyName} — Complete ERP Project Report & AI Blueprint`;
        const body = `Please find attached Project Report.pdf (${pdf.sizeKB} KB) covering complete English & Bengali Operating Guide, Architecture Diagram, Voice AI commands, and Self-Healing status.`;
        triggerExternalShareLink(
          buildEmailShareHref({ email: compState.email || OFFICIAL_PARTY_EMAIL, subject, body })
        );
        setProjectReportStatus('Project Report.pdf downloaded & Email composer opened.');
      }
      playVerifiedBeep();
    } catch (err) {
      playAlertBeep();
      setProjectReportErr(err instanceof Error ? err.message : 'Share failed.');
    } finally {
      setProjectReportBusy(false);
    }
  };

  const handleTriggerCleanerNow = async () => {
    setProjectReportErr(null);
    try {
      if (onRun24hCleaner) {
        const rep = await onRun24hCleaner();
        setLocalCleanerReport(rep);
        setProjectReportStatus(rep.summaryEn);
      }
      playVerifiedBeep();
    } catch (err) {
      playAlertBeep();
      setProjectReportErr(err instanceof Error ? err.message : 'Error Cleaner failed.');
    }
  };

  // Staff creation form (50+ concurrent branch staff logins)
  const [staffCode, setStaffCode] = useState(`DRC-STF-${String(staffAccounts.length + 1).padStart(2, '0')}`);
  const [staffName, setStaffName] = useState('');
  const [staffRole, setStaffRole] = useState<StaffRole>('Billing');
  const [staffBranch, setStaffBranch] = useState<string>('KOL-HQ');
  const [staffPin, setStaffPin] = useState('1234');
  const [staffBankName, setStaffBankName] = useState('');
  const [staffBankAcc, setStaffBankAcc] = useState('');
  const [staffBankIfsc, setStaffBankIfsc] = useState('');
  const [staffUpi, setStaffUpi] = useState('');
  const [staffPerms, setStaffPerms] = useState<PermissionKey[]>([
    'dashboard',
    'lr',
    'billing',
    'reports',
  ]);
  const [staffSearch, setStaffSearch] = useState('');
  const debouncedStaffSearch = useDebouncedValue(staffSearch, 200);
  const [revealedStaffIds, setRevealedStaffIds] = useState<Record<string, boolean>>({});
  const [editingPwdId, setEditingPwdId] = useState<string | null>(null);
  const [editingPwdValue, setEditingPwdValue] = useState('');

  const [loginCode, setLoginCode] = useState('');
  const [loginPin, setLoginPin] = useState('');
  const [loginMsg, setLoginMsg] = useState<string | null>(null);

  // Company Settings Form
  const [compState, setCompState] = useState<CompanySettings>(company);
  const [newFyInput, setNewFyInput] = useState('FY 2027-28');

  // Smart Bulk Data Import State (Excel / CSV)
  const [importEntity, setImportEntity] = useState<ImportEntityType>('consignments');
  const [importTargetFy, setImportTargetFy] = useState<string>(activeFy || 'FY 2025-26');
  const [parsedImport, setParsedImport] = useState<{
    records: Array<Record<string, unknown>>;
    previewHeaders: string[];
    previewRows: string[][];
    fileName: string;
  } | null>(null);
  const [importing, setImporting] = useState(false);

  // Closing-to-Opening Balance Carry Forward State
  const [carrySourceFy, setCarrySourceFy] = useState('FY 2025-26');
  const [carryTargetFy, setCarryTargetFy] = useState('FY 2026-27');

  // Dropdown Master Management State
  type MasterTabKey = DropdownCategoryKey | 'districts' | 'creditDays';
  const [ddTab, setDdTab] = useState<MasterTabKey>('goodsTypes');
  const [ddSearch, setDdSearch] = useState('');
  const [ddNewItem, setDdNewItem] = useState('');
  const [ddSelectedState, setDdSelectedState] = useState('19 - West Bengal');
  const [ddEditingItem, setDdEditingItem] = useState<string | null>(null);
  const [ddEditingText, setDdEditingText] = useState('');
  const [ddNewCreditDay, setDdNewCreditDay] = useState('45');

  // Autonomous Multi-AI Engine & Universal AI Fallback Adapter State (Master Admin only)
  const [aiStatus, setAiStatus] = useState<{
    geminiConfigured: boolean;
    activeGeminiModel: string;
    geminiModelSource: string;
    geminiFetchedAt: number | null;
    openaiConfigured: boolean;
    openaiHint: string;
    openaiSource: string;
    openaiModel: string;
    anthropicConfigured: boolean;
    anthropicHint: string;
    anthropicSource: string;
    anthropicModel: string;
    lastProviderUsed?: string;
    lastModelUsed?: string;
  } | null>(null);
  const [openaiKeyInput, setOpenaiKeyInput] = useState('');
  const [openaiModelInput, setOpenaiModelInput] = useState('gpt-4o-mini');
  const [anthropicKeyInput, setAnthropicKeyInput] = useState('');
  const [anthropicModelInput, setAnthropicModelInput] = useState('claude-sonnet-4-20250514');
  const [aiFallbackPwd, setAiFallbackPwd] = useState('');
  const [aiFallbackBusy, setAiFallbackBusy] = useState(false);
  const [aiFallbackMsg, setAiFallbackMsg] = useState<string | null>(null);
  const [aiFallbackErr, setAiFallbackErr] = useState<string | null>(null);

  // Phase 1 Clean Slate Reset & Selective Deep Storage Wipe State
  const [repairingLegacy, setRepairingLegacy] = useState(false);
  const [cleanSlatePwd, setCleanSlatePwd] = useState('');
  const [cleanSlateConfirmText, setCleanSlateConfirmText] = useState('');
  const [cleanDriveAlso, setCleanDriveAlso] = useState(true);
  const [selectiveCols, setSelectiveCols] = useState<string[]>([...WIPEABLE_ERP_COLLECTIONS]);
  const [wipeIdbRawOpt, setWipeIdbRawOpt] = useState(true);
  const [wipeLocalCacheOpt, setWipeLocalCacheOpt] = useState(true);
  const [wipeCacheStorageOpt, setWipeCacheStorageOpt] = useState(true);
  const [cleanSlateBusy, setCleanSlateBusy] = useState(false);
  const [cleanSlateMsg, setCleanSlateMsg] = useState<string | null>(null);
  const [cleanSlateErr, setCleanSlateErr] = useState<string | null>(null);
  const [masterKillSwitchBusy, setMasterKillSwitchBusy] = useState(false);
  const [exportingAppVault, setExportingAppVault] = useState(false);

  const fyChoices = useMemo(() => {
    const set = new Set<string>([...PRECREATED_FYS, ...(compState.availableFys || []), activeFy]);
    return Array.from(set).sort();
  }, [compState.availableFys, activeFy]);

  useEffect(() => {
    setCompState(company);
  }, [company]);

  useEffect(() => {
    setAdminNewId(adminUserId || 'admin');
  }, [adminUserId]);

  useEffect(() => {
    return subscribeVersionStatus(setVersionInfo);
  }, []);

  useEffect(() => {
    let active = true;
    void scanUnusedScratchFilesInIdb()
      .then((list) => {
        if (active) setIdbScratchFiles(list);
      })
      .catch(() => {
        // Ignore IDB read issues on locked contexts
      });
    return () => {
      active = false;
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'settings' || !isMasterAdmin || activeStaffSession) return;
    let active = true;
    fetch('/api/ai/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setAiStatus(data);
        if (data.openaiModel) setOpenaiModelInput(String(data.openaiModel));
        if (data.anthropicModel) setAnthropicModelInput(String(data.anthropicModel));
      })
      .catch(() => {
        // Offline graceful mode
      });
    return () => {
      active = false;
    };
  }, [mode, isMasterAdmin, activeStaffSession]);

  const filteredStaff = useMemo(() => {
    const q = debouncedStaffSearch.trim().toLowerCase();
    if (!q) return staffAccounts;
    return staffAccounts.filter((s) =>
      `${s.staffCode} ${s.displayName} ${s.role} ${s.branchCode || 'ALL'}`.toLowerCase().includes(q)
    );
  }, [staffAccounts, debouncedStaffSearch]);

  const buildCompleteVaultBundle = () => ({
    exportedAt: new Date().toISOString(),
    company: compState,
    ...allData,
    ...(logisticsData
      ? {
          logisticsParties: logisticsData.parties,
          logisticsVehicles: logisticsData.vehicles,
          logisticsDrivers: logisticsData.drivers,
          logisticsDockets: logisticsData.dockets,
          logisticsManifests: logisticsData.manifests,
          logisticsInvoices: logisticsData.invoices,
          logisticsLedgers: logisticsData.ledgers,
        }
      : {}),
  });

  const ensureAuthorizedDriveReady = (): boolean => {
    if (!driveAccessToken) {
      void onSwitchGmail();
      return false;
    }
    if (!isAuthorizedBackupDriveEmail(connectedEmail)) {
      playAlertBeep();
      setDriveError(
        `Drive Security Lock: Sync & Restore locked strictly to ${MASTER_ADMIN_EMAIL} (current: ${connectedEmail || 'unverified'}). Switch Gmail to ${MASTER_ADMIN_EMAIL}.`
      );
      return false;
    }
    return true;
  };

  const handleRequestVaultOtp = () => {
    const ch = issueTwoFactorOtpChallenge('Unlock Backup & Restore Vault');
    setVaultOtpChallenge(ch);
    setVaultGateError(null);
    playVerifiedBeep();
  };

  const handleUnlockVaultSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = unlockBackupVaultWithPinAndOtp({
      pin: vaultPinInput,
      otp: vaultOtpInput,
    });
    if (!res.unlocked) {
      playAlertBeep();
      setVaultGateError(res.error || 'PIN or 2FA OTP verification failed.');
      return;
    }
    playVerifiedBeep();
    setVaultUnlocked(true);
    setVaultGateError(null);
    setVaultPinInput('');
    setVaultOtpInput('');
  };

  const handleBackupToDrive = () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    onShowConfirm({
      title: 'Upload SHA-256 Sealed Union Backup & Structured Folders to Google Drive?',
      description: `Runs Append-Only Union Merge (local + Drive), updates Master_Backup_DRC.json.gz + ${dailySnapshotName}, and organizes Data_Files/<FY newest-first>, Driver/, Owner/, Broker/, and Vehicle_Numbers/ on ${MASTER_ADMIN_EMAIL}.`,
      confirmLabel: 'Union Merge & Backup All Folders',
      onConfirm: async () => {
        setBusyDrive(true);
        setDriveError(null);
        try {
          const remote = await downloadMasterBackupFromDrive(
            driveAccessToken,
            connectedEmail
          ).catch(() => null);
          const unionMerged = unionMergeBackupBundles(buildCompleteVaultBundle(), remote);
          const res = await uploadMasterBackupToDrive(
            driveAccessToken,
            unionMerged,
            connectedEmail
          );
          const snap = await uploadDailyVaultSnapshotToDrive({
            accessToken: driveAccessToken,
            payload: unionMerged,
            connectedEmail,
          });
          const structuredRes = await syncStructuredDriveHierarchyBackup({
            accessToken: driveAccessToken,
            connectedEmail,
            bundle: unionMerged,
            activeFy,
          });
          setLastSealHex(res.sha256);
          const rawKb = Math.max(1, Math.round(res.rawBytes / 1024));
          const compKb = Math.max(1, Math.round(res.compressedBytes / 1024));
          const pctSaved =
            res.rawBytes > 0 ? Math.max(0, Math.round((1 - res.compressedBytes / res.rawBytes) * 100)) : 0;
          playVerifiedBeep();
          setDriveStatus(
            `SHA-256 Sealed (${res.sha256.slice(0, 12)}…) · Synced ${res.recordCount} records to ${res.name} (${compKb} KB vs ${rawKb} KB · ${pctSaved}% saved), ${snap.name}, plus Structured Folders (Data_Files/${structuredRes.fyFolders.join(', ')}, Driver [${structuredRes.totalMasters.drivers}], Owner [${structuredRes.totalMasters.owners}], Broker [${structuredRes.totalMasters.brokers}], Vehicle_Numbers [${structuredRes.totalMasters.vehicles}]).`
          );
          const files = await listDriveBackupFiles(driveAccessToken);
          setDriveFiles(files);
        } catch (err) {
          playAlertBeep();
          setDriveError(err instanceof Error ? err.message : 'Drive backup failed');
        } finally {
          setBusyDrive(false);
        }
      },
    });
  };

  const handleBackupStructuredFoldersOnly = async () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setBusyDrive(true);
    setDriveError(null);
    try {
      const res = await syncStructuredDriveHierarchyBackup({
        accessToken: driveAccessToken,
        connectedEmail,
        bundle: buildCompleteVaultBundle(),
        activeFy,
      });
      playVerifiedBeep();
      setDriveStatus(
        `Structured Drive Folders Synced (${res.uploadedFiles.length} files): Data_Files [${res.fyFolders.join(', ')}] (newest-first) · Driver [${res.totalMasters.drivers}] · Owner [${res.totalMasters.owners}] · Broker [${res.totalMasters.brokers}] · Vehicle_Numbers [${res.totalMasters.vehicles}].`
      );
      const files = await listDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Structured folder sync failed.');
    } finally {
      setBusyDrive(false);
    }
  };

  const handleRestoreStructuredFolders = () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    onShowConfirm({
      title: 'Restore from Structured Google Drive Folders?',
      description:
        'Downloads Driver/, Owner/, Broker/, Vehicle_Numbers/, and all Financial Year folders inside Data_Files/ from Google Drive, verifies SHA-256 checksums, and safely union-merges them without deleting local records.',
      confirmLabel: 'Verify & Restore Structured Folders',
      variant: 'danger',
      onConfirm: async () => {
        setBusyDrive(true);
        setDriveError(null);
        try {
          const res = await restoreStructuredDriveHierarchyBackup({
            accessToken: driveAccessToken,
            connectedEmail,
          });
          if (!res) {
            setDriveError(
              'No files found inside structured Drive folders (Data_Files, Driver, Owner, Broker, Vehicle_Numbers) yet.'
            );
            return;
          }
          await restoreErpBackupBundle(res.bundle);
          playVerifiedBeep();
          setDriveStatus(
            `Restored from Structured Drive Folders (FYs: ${res.restoredFyFolders.join(', ') || 'None'}): Drivers [${res.restoredCounts.drivers}], Owners [${res.restoredCounts.owners}], Brokers [${res.restoredCounts.brokers}], Vehicles [${res.restoredCounts.vehicles}], Docs & Tx [${res.restoredCounts.transactionsAndDocs}].`
          );
        } catch (err) {
          playAlertBeep();
          setDriveError(
            err instanceof Error ? err.message : 'Structured folder restore failed.'
          );
        } finally {
          setBusyDrive(false);
        }
      },
    });
  };

  const handleExportWindowsAndroidAppsToDrive = async () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setExportingAppVault(true);
    setDriveError(null);
    try {
      const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await exportWindowsAndAndroidAppPackagesToDrive({
        accessToken: driveAccessToken,
        connectedEmail,
        appOrigin,
        companyName: compState.companyName || 'DOLPHIN ROAD CARRIER',
      });
      playVerifiedBeep();
      setDriveStatus(
        `Exported DRC_Windows_App (${res.windowsFiles.length} files) & DRC_Android_App (${res.androidFiles.length} files) to Google Drive inside DOLPHIN_ROAD_CARRIERS_MASTER/${INSTALLER_VAULT_FOLDER}.`
      );
      const files = await listDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
    } catch (err) {
      playAlertBeep();
      setDriveError(
        err instanceof Error ? err.message : 'Failed to export Windows/Android app packages to Drive.'
      );
    } finally {
      setExportingAppVault(false);
    }
  };

  const handleUploadDailySnapshot = async () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setBusyDrive(true);
    setDriveError(null);
    try {
      const remote = await downloadMasterBackupFromDrive(driveAccessToken, connectedEmail).catch(
        () => null
      );
      const unionMerged = unionMergeBackupBundles(buildCompleteVaultBundle(), remote);
      const snap = await uploadDailyVaultSnapshotToDrive({
        accessToken: driveAccessToken,
        payload: unionMerged,
        connectedEmail,
      });
      setLastSealHex(snap.sha256);
      playVerifiedBeep();
      setDriveStatus(
        `Daily Snapshot Saved: ${snap.name} (${Math.max(1, Math.round(snap.bytes / 1024))} KB · ${snap.recordCount} records · SHA-256 ${snap.sha256.slice(0, 12)}…).`
      );
      const files = await listDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Daily snapshot upload failed.');
    } finally {
      setBusyDrive(false);
    }
  };

  const handleRestoreDailySnapshot = () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    onShowConfirm({
      title: `Restore Daily Snapshot (${dailySnapshotName})?`,
      description: `Downloads latest DRC_VAULT_SNAPSHOT_YYYY-MM-DD.json from ${MASTER_ADMIN_EMAIL}, verifies SHA-256 integrity, and performs Append-Only Union Merge without deleting local entries.`,
      confirmLabel: 'Verify & Restore Snapshot',
      variant: 'danger',
      onConfirm: async () => {
        setBusyDrive(true);
        setDriveError(null);
        try {
          const snap = await downloadDailyVaultSnapshotFromDrive({
            accessToken: driveAccessToken,
            connectedEmail,
          });
          if (!snap) {
            setDriveError('No DRC_VAULT_SNAPSHOT_YYYY-MM-DD.json found in Google Drive yet.');
            return;
          }
          await restoreErpBackupBundle(snap.payload);
          await restoreLogisticsBackupBundle(snap.payload);
          playVerifiedBeep();
          setDriveStatus(
            `Daily Snapshot "${snap.fileName}" verified (SHA-256) and union-restored cleanly.`
          );
        } catch (err) {
          playAlertBeep();
          setDriveError(err instanceof Error ? err.message : 'Daily snapshot restore failed.');
        } finally {
          setBusyDrive(false);
        }
      },
    });
  };

  const handleUploadIsolated5Files = async () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setBusyDrive(true);
    setDriveError(null);
    try {
      const fyNorm = normalizeFyLabel(activeFy);
      const matchFy = (recFy?: string) => !recFy || normalizeFyLabel(recFy) === fyNorm;

      const ftlPayload = {
        division: 'FTL',
        financialYear: fyNorm,
        consignments: allData.consignments.filter((c) => matchFy(c.financialYear)),
        invoices: allData.invoices.filter((i) => matchFy(i.financialYear)),
        quotations: allData.quotations,
        lorryHires: allData.lorryHires.filter((l) => matchFy(l.financialYear)),
        transactions: allData.transactions.filter((t) => matchFy(t.financialYear)),
        bankReceipts: (allData.bankReceipts || []).filter((b) => matchFy(b.financialYear)),
        staffCommissions: (allData.staffCommissions || []).filter((s) => matchFy(s.financialYear)),
      };

      const logi = logisticsData || {
        parties: [],
        vehicles: [],
        drivers: [],
        dockets: [],
        manifests: [],
        invoices: [],
        ledgers: [],
      };
      const buildDivisionPayload = (div: 'LOGISTICS' | 'PTL' | 'COURIER') => ({
        division: div,
        financialYear: fyNorm,
        logistics_dockets: logi.dockets.filter(
          (d) => getLogisticsDivisionFromId(d.id) === div && matchFy(d.financialYear)
        ),
        logistics_manifests: logi.manifests.filter(
          (m) => getLogisticsDivisionFromId(m.id) === div && matchFy(m.financialYear)
        ),
        logistics_invoices: logi.invoices.filter(
          (i) => getLogisticsDivisionFromId(i.id) === div && matchFy(i.financialYear)
        ),
        logistics_ledgers: logi.ledgers.filter(
          (l) => getLogisticsDivisionFromId(l.id) === div && matchFy(l.financialYear)
        ),
      });

      const mastersVaultPayload = {
        company: compState,
        parties: allData.parties,
        vehicles: allData.vehicles,
        drivers: allData.drivers,
        declarations: allData.declarations,
        staff_accounts: staffAccounts,
        logistics_parties: logi.parties,
        logistics_vehicles: logi.vehicles,
        logistics_drivers: logi.drivers,
      };

      const res = await uploadIsolatedBusinessBackupsToDrive({
        accessToken: driveAccessToken,
        activeFy: fyNorm,
        ftlPayload,
        logisticsPayload: buildDivisionPayload('LOGISTICS'),
        ptlPayload: buildDivisionPayload('PTL'),
        courierPayload: buildDivisionPayload('COURIER'),
        mastersVaultPayload,
        connectedEmail,
      });

      playVerifiedBeep();
      setDriveStatus(
        `App-Only Sandbox Drive Backup Complete: Uploaded ${res.uploadedFiles.length} SHA-256 sealed JSON files (${res.names.all.join(', ')}) + ensured inactive "${INSTALLER_VAULT_FOLDER}" folder.`
      );
      const files = await listDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Isolated 5-file Drive backup failed');
    } finally {
      setBusyDrive(false);
    }
  };

  const handleRestoreIsolatedFile = async (fileName: string) => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setBusyDrive(true);
    setDriveError(null);
    try {
      const payload = await downloadIsolatedBusinessFileFromDrive(
        driveAccessToken,
        fileName,
        connectedEmail
      );
      if (!payload) {
        setDriveError(`"${fileName}" was not found in your App Sandbox Drive folder yet. Upload first.`);
        return;
      }
      if (fileName === isolatedDriveNames.ftl) {
        await restoreErpBackupBundle(payload);
      } else if (fileName === isolatedDriveNames.mastersVault) {
        await restoreErpBackupBundle(payload);
        await restoreLogisticsBackupBundle(payload);
      } else {
        await restoreLogisticsBackupBundle(payload);
      }
      playVerifiedBeep();
      setDriveStatus(`SHA-256 verified & union-restored isolated business data from "${fileName}".`);
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : `Restore of ${fileName} failed.`);
    } finally {
      setBusyDrive(false);
    }
  };

  const handleVerifyDrivePinAndSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = unlockBackupVaultWithPinAndOtp({
      pin: drivePinInput,
      otp: driveOtpInput,
    });
    if (!res.unlocked) {
      playAlertBeep();
      setDrivePinError(res.error || 'Invalid Admin PIN or 6-digit 2FA OTP.');
      return;
    }
    setVaultUnlocked(true);
    setDrivePinError(null);
    setDrivePinModalOpen(false);
    setDrivePinInput('');
    setDriveOtpInput('');
    await onSwitchGmail();
  };

  const handleSaveNewAdminPin = () => {
    const clean = newAdminPinInput.trim();
    if (clean.length < 4) {
      setDriveError('Admin Security PIN must be at least 4 characters.');
      return;
    }
    saveAdminPin(clean);
    setDriveError(null);
    setDriveStatus('Admin Security PIN updated cleanly in local device security vault.');
  };

  const handleAutoCollectSelected = async (fileList: FileList | null, forcedFy?: string) => {
    if (!fileList || fileList.length === 0) return;
    const rawFiles = Array.from(fileList);
    const normalizedForcedFy = forcedFy ? normalizeFyLabel(forcedFy) : undefined;
    const isFolderSelection =
      Boolean(normalizedForcedFy) ||
      rawFiles.some((f) => Boolean((f as File & { webkitRelativePath?: string }).webkitRelativePath));

    // Security allowlist check: in VFP/KURVFP folder upload, skip core VFP program/index files (.exe, .fxp, .app, .dll, .prg, .cdx, .dbc)
    // cleanly without aborting; still block malicious scripts/executables on standalone non-VFP uploads.
    for (const f of rawFiles) {
      if (isFolderSelection && (isFoxProProgramOrIndexFile(f.name) || isScratchFoxProFileName(f.name))) {
        continue;
      }
      if (isBlockedDangerousFileName(f.name)) {
        const chk = validateSafeUploadFile(f, 'foxpro_batch');
        playAlertBeep();
        setDriveError(
          chk.reason ||
            `Security Blocker: File "${f.name}" rejected (.exe, .bat, .vbs, .js executables/scripts are strictly blocked).`
        );
        return;
      }
    }

    const safeFiles = rawFiles.filter(
      (f) =>
        (isFolderSelection && (isFoxProProgramOrIndexFile(f.name) || isScratchFoxProFileName(f.name))) ||
        validateSafeUploadFile(f, 'foxpro_batch').valid
    );

    setAutoCollectTargetFy(normalizedForcedFy || null);
    setAutoCollecting(true);
    setDriveError(null);
    setDriveStatus(null);
    try {
      const res = await autoCollectOldDataFiles({
        files: safeFiles,
        activeFy,
        forcedTargetFy: normalizedForcedFy,
        kurvfpMode: Boolean(normalizedForcedFy),
        bankAccountName: compState.bankName || 'PUNJAB NATIONAL BANK',
        ownerUid,
        branchCode: 'KOL-HQ',
        staffCode: adminUserId || 'ADMIN',
        existingInvoices: allData.invoices,
      });
      setAutoCollectResult(res);
      const idbScratch = await scanUnusedScratchFilesInIdb().catch(() => []);
      setIdbScratchFiles(idbScratch);
      if (res.verificationSummary) {
        setDbfVerification(res.verificationSummary);
        try {
          localStorage.setItem('drc_last_dbf_verify_v1', JSON.stringify(res.verificationSummary));
        } catch {
          // Ignore storage quota issues
        }
      }
      if (res.processedFiles.length === 0) {
        setDriveError(
          `No .DBF or spreadsheet files found in the selected ${normalizedForcedFy ? `${normalizedForcedFy} KURVFP ` : ''}folder.`
        );
      } else {
        const skippedMsg =
          res.skippedProgramFiles.length > 0
            ? ` · Skipped ${res.skippedProgramFiles.length} VFP program/index file(s) (.exe/.fxp/.app/.dll/.prg/.cdx/.dbc)`
            : '';
        setDriveStatus(
          `${normalizedForcedFy ? `[${normalizedForcedFy} KURVFP] ` : ''}Scanned ${res.processedFiles.length} data table(s)${skippedMsg}: Ready ${res.verificationSummary.totalImportedRows} / ${res.verificationSummary.totalActiveRows} active DBF rows.`
        );
      }
    } catch (err) {
      setAutoCollectResult(null);
      setDriveError(err instanceof Error ? err.message : 'KURVFP / Auto-Collect scan failed.');
    } finally {
      setAutoCollecting(false);
    }
  };

  const handleDeleteAllUnusedScratchFiles = async () => {
    setCleaningScratch(true);
    setDriveError(null);
    try {
      const folderNames = (autoCollectResult?.unusedScratchFiles || []).map((x) => x.name);
      const idbNames = idbScratchFiles.map((x) => x.name);
      const res = await deleteUnusedScratchFilesFromIdb([...folderNames, ...idbNames]);
      const removedTotal = res.removedCount + (autoCollectResult?.unusedScratchFiles.length || 0);
      setIdbScratchFiles([]);
      setAutoCollectResult((prev) => (prev ? { ...prev, unusedScratchFiles: [] } : prev));
      playVerifiedBeep();
      setDriveStatus(
        removedTotal > 0
          ? `Cleaned ${removedTotal} unused scratch/temp file(s) from scan & browser archive (${res.remainingCount} active DBF tables preserved).`
          : 'No unused scratch files remained in browser archive.'
      );
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Failed to clean unused scratch files.');
    } finally {
      setCleaningScratch(false);
    }
  };

  const handleConfirmAutoCollectImport = async () => {
    if (!autoCollectResult) return;
    setAutoCollectImporting(true);
    setDriveError(null);
    try {
      let totalImported = 0;

      const customerImported = autoCollectResult.parties.filter((p) => p.partyType === 'Customer');
      const nonCustomerImported = autoCollectResult.parties.filter((p) => p.partyType !== 'Customer');
      const partySync = restoreHeadPartiesToBillingCustomers(
        allData.parties,
        [...allData.consignments, ...autoCollectResult.consignments],
        [...allData.invoices, ...autoCollectResult.invoices],
        customerImported
      );

      const partiesToUpsert = [...partySync.restoredParties, ...nonCustomerImported];
      if (partiesToUpsert.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'parties',
          partiesToUpsert as unknown as Array<Record<string, unknown>>
        );
      }
      if (partySync.duplicatePartyIds.length > 0) {
        await bulkRemoveDocuments('parties', partySync.duplicatePartyIds);
      }

      const combinedVehicleMap = new Map<string, Vehicle>();
      for (const v of allData.vehicles) combinedVehicleMap.set(v.id, v);
      for (const v of autoCollectResult.vehicles) combinedVehicleMap.set(v.id, v);
      const vehicleCleanup = cleanAndDeduplicateVehicles(Array.from(combinedVehicleMap.values()));
      const importedVehicleIdSet = new Set(autoCollectResult.vehicles.map((v) => v.id));
      const updatedVehicleIdSet = new Set(vehicleCleanup.updatedVehicles.map((v) => v.id));
      const vehiclesToUpsert = vehicleCleanup.cleanVehicles.filter(
        (v) => importedVehicleIdSet.has(v.id) || updatedVehicleIdSet.has(v.id)
      );
      if (vehiclesToUpsert.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'vehicles',
          vehiclesToUpsert as unknown as Array<Record<string, unknown>>
        );
      }
      const vehicleIdsToDelete = vehicleCleanup.removedVehicleIds.filter((id) =>
        allData.vehicles.some((v) => v.id === id)
      );
      if (vehicleIdsToDelete.length > 0) {
        await bulkRemoveDocuments('vehicles', vehicleIdsToDelete);
      }

      // Clean & deduplicate combined Drivers so misclassified parties/duplicates never persist
      const combinedDriverMap = new Map<string, Driver>();
      for (const d of allData.drivers) combinedDriverMap.set(d.id, d);
      for (const d of autoCollectResult.drivers) combinedDriverMap.set(d.id, d);
      const allCombinedParties = [...partySync.mergedParties, ...nonCustomerImported];
      const driverCleanup = cleanAndDeduplicateDrivers({
        drivers: Array.from(combinedDriverMap.values()),
        parties: allCombinedParties,
        invoices: [...allData.invoices, ...autoCollectResult.invoices],
        consignments: [...allData.consignments, ...autoCollectResult.consignments],
        lorryHires: [...allData.lorryHires, ...autoCollectResult.lorryHires],
        extraBillingPartyNames: customerImported.map((p) => p.name),
      });

      const importedDriverIdSet = new Set(autoCollectResult.drivers.map((d) => d.id));
      const updatedDriverIdSet = new Set(driverCleanup.updatedDrivers.map((d) => d.id));
      const driversToUpsert = driverCleanup.cleanDrivers.filter(
        (d) => importedDriverIdSet.has(d.id) || updatedDriverIdSet.has(d.id)
      );
      if (driversToUpsert.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'drivers',
          driversToUpsert as unknown as Array<Record<string, unknown>>
        );
      }
      for (const remDrvId of driverCleanup.removedDriverIds) {
        if (allData.drivers.some((d) => d.id === remDrvId)) {
          await removeDocument('drivers', remDrvId);
        }
      }

      if (autoCollectResult.consignments.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'consignments',
          autoCollectResult.consignments as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.invoices.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'invoices',
          autoCollectResult.invoices as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.lorryHires.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'lorry_hires',
          autoCollectResult.lorryHires as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.transactions.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'transactions',
          autoCollectResult.transactions as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.bankReceipts.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'bank_receipts',
          autoCollectResult.bankReceipts as unknown as Array<Record<string, unknown>>
        );
      }

      // Sync division-isolated PTL / LOGISTICS / COURIER masters & records
      if (autoCollectResult.logisticsParties.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_parties',
          autoCollectResult.logisticsParties as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.logisticsVehicles.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_vehicles',
          autoCollectResult.logisticsVehicles as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.logisticsDrivers.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_drivers',
          autoCollectResult.logisticsDrivers as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.logisticsDockets.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_dockets',
          autoCollectResult.logisticsDockets as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.logisticsInvoices.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_invoices',
          autoCollectResult.logisticsInvoices as unknown as Array<Record<string, unknown>>
        );
      }
      if (autoCollectResult.logisticsLedgers.length > 0) {
        totalImported += await bulkUpsertDocuments(
          'logistics_ledgers',
          autoCollectResult.logisticsLedgers as unknown as Array<Record<string, unknown>>
        );
      }

      const targetFyNorm = autoCollectResult.forcedTargetFy || autoCollectTargetFy || '';
      const hasFyOpenings = Object.keys(autoCollectResult.fyPartyOpeningBalances || {}).length > 0;
      const shouldCarryForward2526To2627 =
        targetFyNorm === 'FY 2025-26' ||
        (!targetFyNorm && autoCollectResult.detectedFys.includes('FY 2025-26'));

      const mergedFyOpenings: Record<string, Record<string, FyOpeningBalanceEntry>> = {
        ...(compState.fyOpeningBalances || {}),
      };
      for (const [fyKey, partyMap] of Object.entries(autoCollectResult.fyPartyOpeningBalances || {})) {
        const normFy = normalizeFyLabel(fyKey);
        mergedFyOpenings[normFy] = {
          ...(mergedFyOpenings[normFy] || {}),
          ...partyMap,
        };
      }

      const uniq = (a: string[] = [], b: string[] = []) => Array.from(new Set([...a, ...b]));
      const mergedPlaces = uniq(compState.dropdownMaster?.deliveryPlaces, autoCollectResult.destinations);
      const mergedGoods = uniq(compState.dropdownMaster?.goodsTypes, autoCollectResult.materials);
      const mergedCc = uniq(compState.dropdownMaster?.costCenters, autoCollectResult.costCenters);
      const mergedPlants = uniq(compState.dropdownMaster?.plantCodes, autoCollectResult.plantCodes);
      const mergedGroups = uniq(compState.dropdownMaster?.accountGroups, autoCollectResult.accountGroups);
      const mergedPkg = uniq(compState.dropdownMaster?.packageModes, autoCollectResult.packageModes);
      const mergedRate = uniq(compState.dropdownMaster?.rateModes, autoCollectResult.rateModes);
      const mergedInvDesc = uniq(compState.dropdownMaster?.invoiceDescriptions, autoCollectResult.invoiceDescriptions);
      const mergedFys = Array.from(
        new Set(
          [
            ...(compState.availableFys || []),
            ...(targetFyNorm ? [targetFyNorm] : []),
            ...(shouldCarryForward2526To2627 ? ['FY 2025-26', 'FY 2026-27'] : []),
            ...autoCollectResult.detectedFys,
          ].map((f) => normalizeFyLabel(f))
        )
      ).sort();

      let nextComp: CompanySettings = {
        ...compState,
        availableFys: mergedFys,
        fyOpeningBalances: mergedFyOpenings,
        dropdownMaster: {
          ...(compState.dropdownMaster || {}),
          deliveryPlaces: mergedPlaces,
          goodsTypes: mergedGoods,
          costCenters: mergedCc,
          plantCodes: mergedPlants,
          accountGroups: mergedGroups,
          packageModes: mergedPkg,
          rateModes: mergedRate,
          invoiceDescriptions: mergedInvDesc,
        },
      };

      let carryForwardMsg = '';
      if (shouldCarryForward2526To2627) {
        const mergeById = <T extends { id: string }>(base: T[], incoming: T[]): T[] => {
          const map = new Map<string, T>();
          for (const item of base) map.set(item.id, item);
          for (const item of incoming) map.set(item.id, item);
          return Array.from(map.values());
        };
        const closing2526 = computeFyClosingBalances({
          sourceFy: 'FY 2025-26',
          parties: allCombinedParties,
          invoices: mergeById(allData.invoices, autoCollectResult.invoices),
          lorryHires: mergeById(allData.lorryHires, autoCollectResult.lorryHires),
          transactions: mergeById(allData.transactions, autoCollectResult.transactions),
          consignments: mergeById(allData.consignments, autoCollectResult.consignments),
          company: nextComp,
        });
        nextComp = {
          ...nextComp,
          fyOpeningBalances: {
            ...(nextComp.fyOpeningBalances || {}),
            'FY 2026-27': {
              ...(nextComp.fyOpeningBalances?.['FY 2026-27'] || {}),
              ...closing2526.carryForwardMap,
            },
          },
        };
        carryForwardMsg = ` Auto-carried forward ${closing2526.rows.length} FY 2025-26 Closing Balances into FY 2026-27 Opening Balances.`;
      }

      if (
        autoCollectResult.destinations.length > 0 ||
        autoCollectResult.materials.length > 0 ||
        autoCollectResult.costCenters.length > 0 ||
        autoCollectResult.plantCodes.length > 0 ||
        autoCollectResult.accountGroups.length > 0 ||
        autoCollectResult.packageModes.length > 0 ||
        autoCollectResult.rateModes.length > 0 ||
        autoCollectResult.invoiceDescriptions.length > 0 ||
        autoCollectResult.detectedFys.length > 0 ||
        hasFyOpenings ||
        shouldCarryForward2526To2627
      ) {
        setCompState(nextComp);
        await saveSettingsDocument('company', { ...nextComp, ownerUid }, hasCustomSettings);
      }

      playVerifiedBeep();
      const drvCleanedMsg =
        driverCleanup.removedDriverIds.length > 0
          ? ` Cleaned ${driverCleanup.removedDriverIds.length} duplicate/misclassified driver(s).`
          : '';
      const fyTagMsg = targetFyNorm
        ? ` Financial Year isolated to ${targetFyNorm}.`
        : autoCollectResult.detectedFys.length > 0
          ? ` Financial Years tagged: ${autoCollectResult.detectedFys.join(', ')}.`
          : '';
      const skippedMsg =
        autoCollectResult.skippedProgramFiles.length > 0
          ? ` Skipped ${autoCollectResult.skippedProgramFiles.length} VFP program/index file(s).`
          : '';
      setDriveStatus(
        `KURVFP Import Complete (.DBF + .FPT/.DBT): ✅ Imported ${autoCollectResult.verificationSummary.totalImportedRows} / ${autoCollectResult.verificationSummary.totalActiveRows} Total DBF Rows (${totalImported} FTL + PTL/Logistics/Courier records synced, ${autoCollectResult.destinations.length} stations, ${autoCollectResult.materials.length} items).${fyTagMsg}${carryForwardMsg}${skippedMsg}${drvCleanedMsg}`
      );
      setAutoCollectResult(null);
      setAutoCollectTargetFy(null);
      const idbScratch = await scanUnusedScratchFilesInIdb().catch(() => []);
      setIdbScratchFiles(idbScratch);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'KURVFP Folder import failed.');
    } finally {
      setAutoCollectImporting(false);
    }
  };

  const handleRunLegacyRepair = async () => {
    setRepairingLegacy(true);
    setDriveError(null);
    setDriveStatus(null);
    try {
      const res = await runLegacyDataRepairAndMigration({
        ownerUid,
        branchCode: 'KOL-HQ',
        staffCode: adminUserId || 'ADMIN',
        activeFy,
      });
      playVerifiedBeep();
      setDriveStatus(`✅ ${res.summaryText}`);
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Legacy data repair failed.');
    } finally {
      setRepairingLegacy(false);
    }
  };

  const executeWipeFlow = async (modeType: 'deep_all' | 'selective') => {
    setCleanSlateErr(null);
    setCleanSlateMsg(null);
    if (!isMasterAdmin || activeStaffSession) {
      setCleanSlateErr('Only Master Admin can perform Deep Storage Wipe or Selective Delete.');
      return;
    }
    if (cleanSlateConfirmText.trim().toUpperCase() !== 'CLEAR ALL') {
      playAlertBeep();
      setCleanSlateErr('Please type CLEAR ALL in the confirmation box before wiping.');
      return;
    }
    if (
      modeType === 'selective' &&
      selectiveCols.length === 0 &&
      !wipeIdbRawOpt &&
      !wipeLocalCacheOpt &&
      !wipeCacheStorageOpt &&
      !cleanDriveAlso
    ) {
      setCleanSlateErr('Select at least one data table or storage layer to delete.');
      return;
    }
    setCleanSlateBusy(true);
    try {
      const session = loadSavedErpSession();
      const res = await clearAllErpDataCleanSlate({
        session,
        adminPassword: cleanSlatePwd,
        selectedCollections:
          modeType === 'deep_all' ? [...WIPEABLE_ERP_COLLECTIONS] : selectiveCols,
        wipeIdbRawDbf: modeType === 'deep_all' ? true : wipeIdbRawOpt,
        wipeLocalStorageCaches: modeType === 'deep_all' ? true : wipeLocalCacheOpt,
        wipeCacheStorage: modeType === 'deep_all' ? true : wipeCacheStorageOpt,
        wipeFirestore: true,
      });

      let driveCleanMsg = '';
      if (cleanDriveAlso && driveAccessToken && isAuthorizedBackupDriveEmail(connectedEmail)) {
        const drvRes = await cleanOldAndJunkDriveFiles({
          accessToken: driveAccessToken,
          connectedEmail,
          mode: 'wipe_backups_clean_slate',
        });
        driveCleanMsg = ` Google Drive cleaned: moved ${drvRes.trashedCount} old/junk backup file(s) across [${drvRes.cleanedFolders.join(', ') || 'Master Vault'}] to Trash.`;
        const files = await listDriveBackupFiles(driveAccessToken).catch(() => []);
        setDriveFiles(files);
      } else if (cleanDriveAlso && !driveAccessToken) {
        driveCleanMsg = ' (Google Drive not connected — connect Gmail if you also want Drive backups wiped.)';
      }

      playVerifiedBeep();
      setCleanSlatePwd('');
      setCleanSlateConfirmText('');
      setDbfVerification(null);
      setAutoCollectResult(null);
      setCleanSlateMsg(
        `${modeType === 'deep_all' ? 'Deep Storage Wipe' : 'Selective Delete'} complete: wiped ${res.wipedDocs} record(s) across ${res.wipedCollections} collection(s) & ${res.clearedCaches} CacheStorage bucket(s).${driveCleanMsg}`
      );
    } catch (err) {
      playAlertBeep();
      setCleanSlateErr(err instanceof Error ? err.message : 'Storage wipe failed.');
    } finally {
      setCleanSlateBusy(false);
    }
  };

  const handleExecuteCleanSlateReset = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeWipeFlow('deep_all');
  };

  const handleToggleMasterSystemSwitch = async (nextEnabled: boolean) => {
    if (!isMasterAdmin || activeStaffSession) return;
    setMasterKillSwitchBusy(true);
    setMasterSystemEnabled(nextEnabled);
    setCompState((prev) => ({ ...prev, masterSystemEnabled: nextEnabled }));
    try {
      await saveSettingsDocument(
        'company',
        {
          ...compState,
          masterSystemEnabled: nextEnabled,
          ownerUid,
        },
        hasCustomSettings
      );
      if (nextEnabled) {
        playVerifiedBeep();
        setDriveStatus('Master System Switch turned ON — Background syncs, auto-backup, and staff access resumed.');
      } else {
        playAlertBeep();
        setDriveStatus('Master System Switch turned OFF — All background tasks/syncs halted and non-Admin staff screens locked.');
      }
    } finally {
      setMasterKillSwitchBusy(false);
    }
  };

  const handleOpenRawArchiveViewer = async () => {
    const tables = await loadRawDbfArchiveFromIdb();
    setRawArchiveTables(tables);
    setRawArchiveSelectedTable(tables[0]?.fileName || '');
    setRawArchiveSearch('');
    setRawArchivePage(1);
    setRawArchiveOpen(true);
  };

  const handleRestoreHeadParties = async () => {
    setCleaningParties(true);
    setDriveError(null);
    try {
      const archivedTables = await loadRawDbfArchiveFromIdb();
      const extracted = extractBillingPartiesFromDbfTables({
        tables: archivedTables,
        ownerUid,
      });

      const { restoredParties, restoredCount, addedCount, duplicatePartyIds, mergedParties } =
        restoreHeadPartiesToBillingCustomers(
          allData.parties,
          allData.consignments,
          allData.invoices,
          extracted.parties
        );

      const driverCleanup = cleanAndDeduplicateDrivers({
        drivers: allData.drivers,
        parties: mergedParties,
        invoices: allData.invoices,
        consignments: allData.consignments,
        lorryHires: allData.lorryHires,
        extraBillingPartyNames: extracted.parties.map((p) => p.name),
      });

      if (
        restoredParties.length === 0 &&
        duplicatePartyIds.length === 0 &&
        driverCleanup.updatedDrivers.length === 0 &&
        driverCleanup.removedDriverIds.length === 0
      ) {
        const billingCount = allData.parties.filter(
          (p) => p.partyType === 'Customer' || p.partyType === 'Consignor' || p.partyType === 'Consignee'
        ).length;
        setDriveStatus(
          `All ${billingCount} Billing Customers (HEAD / MARPARTY / Sundry Debtors) and ${allData.drivers.length} Drivers are already cleanly synced with 0 duplicates.`
        );
        return;
      }

      if (restoredParties.length > 0) {
        await bulkUpsertDocuments(
          'parties',
          restoredParties as unknown as Array<Record<string, unknown>>
        );
      }
      for (const dupPartyId of duplicatePartyIds) {
        await removeDocument('parties', dupPartyId);
      }

      if (driverCleanup.updatedDrivers.length > 0) {
        await bulkUpsertDocuments(
          'drivers',
          driverCleanup.updatedDrivers as unknown as Array<Record<string, unknown>>
        );
      }
      for (const remDrvId of driverCleanup.removedDriverIds) {
        await removeDocument('drivers', remDrvId);
      }

      playVerifiedBeep();
      const { headCount, marpartyCount, sundryDebtorsCount } = extracted.sourceStats;
      const sourceSummary =
        headCount + marpartyCount + sundryDebtorsCount > 0
          ? ` (Archive scanned: HEAD ${headCount}, MARPARTY ${marpartyCount}, SUNDRY DEBTORS ${sundryDebtorsCount})`
          : '';
      const driverSummary =
        driverCleanup.removedDriverIds.length > 0
          ? ` Removed ${driverCleanup.removedDriverIds.length} duplicate/misclassified Driver(s) (${driverCleanup.duplicateCount} duplicate, ${driverCleanup.misclassifiedCount} non-driver/party).`
          : '';
      setDriveStatus(
        `Synced ${restoredCount} unique Billing Customer(s) (${addedCount} new, ${duplicatePartyIds.length} duplicate merged)${sourceSummary}.${driverSummary} All unique parties now appear in 1,000-Party Master Directory & Party Account Ledger.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to sync HEAD / MARPARTY / Debtors billing parties.');
    } finally {
      setCleaningParties(false);
    }
  };

  const handleSeparateBrokersFromCustomers = async () => {
    setCleaningParties(true);
    setDriveError(null);
    try {
      const analysis = analyzeAndSeparateMisclassifiedParties({
        parties: allData.parties,
        drivers: allData.drivers,
        lorryHires: allData.lorryHires,
        invoices: allData.invoices,
        consignments: allData.consignments,
        extraOwnerNames: allData.vehicles.map((v) => v.ownerName || '').filter(Boolean),
      });

      if (analysis.updatedParties.length === 0 && analysis.duplicatePartyIds.length === 0) {
        const customerCount = allData.parties.filter(
          (p) => p.partyType === 'Customer' || p.partyType === 'Consignor' || p.partyType === 'Consignee'
        ).length;
        setDriveStatus(
          `Verified Customer Master (${customerCount} Customers): All Brokers, Vehicle Owners & Drivers are already cleanly separated from Billing Parties.`
        );
        return;
      }

      if (analysis.updatedParties.length > 0) {
        await bulkUpsertDocuments(
          'parties',
          analysis.updatedParties as unknown as Array<Record<string, unknown>>
        );
      }
      for (const dupId of analysis.duplicatePartyIds) {
        await removeDocument('parties', dupId);
      }

      setDriveStatus(
        `Clean / Separate Complete: Moved ${analysis.brokersSeparated} Broker(s), ${analysis.ownersSeparated} Vehicle Owner(s), and ${analysis.driversSeparated} Driver Ledger(s) out of Billing Customers (${analysis.duplicatesMerged} duplicate rows merged). Tax Invoice "Bill To Party *" now shows strictly Customer / Billing Parties.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to separate brokers from billing parties.');
    } finally {
      setCleaningParties(false);
    }
  };

  const handleAutoSortAllDbfRoles = async () => {
    setCleaningParties(true);
    setDriveError(null);
    try {
      const summary = await autoSortAllDbfDataToExactRoles({
        ownerUid,
        activeFy,
        branchCode: activeStaffSession?.branchCode || 'KOL-HQ',
        staffCode: activeStaffSession?.staffCode || 'ADMIN',
        parties: allData.parties,
        vehicles: allData.vehicles,
        drivers: allData.drivers,
        consignments: allData.consignments,
        invoices: allData.invoices,
        lorryHires: allData.lorryHires,
      });
      playVerifiedBeep();
      setDriveStatus(
        `🧹 Auto-Sort DBF Data Complete: Billing Parties [${summary.billingPartiesCount}] | Brokers [${summary.brokersCount}] | Lorry Owners [${summary.ownersCount}] | Drivers [${summary.driversCount}] | Real Vehicles [${summary.vehiclesCount}] — Purged ${summary.vehiclesPurgedCount} placeholder/duplicate vehicle(s), ${summary.driversRemovedCount} non-driver/duplicate(s), ${summary.partiesRemovedCount} duplicate party(s), repaired ${summary.tripsRepairedCount} trip link(s)${summary.marbillInvoicesAddedCount > 0 ? `, synced ${summary.marbillInvoicesAddedCount} marbill invoice(s)` : ''}.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Auto-Sort DBF Data failed.');
    } finally {
      setCleaningParties(false);
    }
  };

  const handleCopyVercelDomain = async () => {
    try {
      await navigator.clipboard.writeText(VERCEL_APP_DOMAIN);
      setCopiedDomain(true);
      setTimeout(() => setCopiedDomain(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleRunDailyDriveCleanup = () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    onShowConfirm({
      title: 'Clean Duplicate, Temp & Junk Files in Google Drive?',
      description: `Moves duplicate/temp/scratch/junk files inside DOLPHIN_ROAD_CARRIERS_MASTER (including Data_Files, Driver, Owner, Broker, and Vehicle_Numbers) to Google Drive Trash while keeping essential backups intact.`,
      confirmLabel: 'Clean Junk Files in Drive',
      variant: 'danger',
      onConfirm: async () => {
        setBusyDrive(true);
        setDriveError(null);
        try {
          const legacyClean = await runDailyDrive8FileCleanup(driveAccessToken);
          const structClean = await cleanOldAndJunkDriveFiles({
            accessToken: driveAccessToken,
            connectedEmail,
            mode: 'junk_only',
          });
          const totalTrashed = legacyClean.trashedCount + structClean.trashedCount;
          playVerifiedBeep();
          setDriveStatus(
            `Google Drive Junk Cleanup Complete: ${totalTrashed} redundant/temp/junk files moved to Trash, ${structClean.keptCount} active structured files preserved inside DOLPHIN_ROAD_CARRIERS_MASTER.`
          );
          const files = await listDriveBackupFiles(driveAccessToken);
          setDriveFiles(files);
        } catch (err) {
          playAlertBeep();
          setDriveError(err instanceof Error ? err.message : 'Drive cleanup failed');
        } finally {
          setBusyDrive(false);
        }
      },
    });
  };

  const handleListDriveFiles = async () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    setBusyDrive(true);
    try {
      const files = await listDriveBackupFiles(driveAccessToken);
      setDriveFiles(files);
      setDriveStatus(`Synced ${files.length} files across DOLPHIN_ROAD_CARRIERS_MASTER folders.`);
    } catch (err) {
      setDriveStatus(err instanceof Error ? err.message : 'Failed to list Drive files');
    } finally {
      setBusyDrive(false);
    }
  };

  const handleRestoreFromDrive = () => {
    if (!ensureAuthorizedDriveReady() || !driveAccessToken) return;
    onShowConfirm({
      title: 'Restore Records from Google Drive (SHA-256 Verified Union Merge)?',
      description: `Downloads Master_Backup_DRC.json.gz from ${MASTER_ADMIN_EMAIL}, verifies SHA-256 tamper seal, and merges all records into local + Firestore without deleting newer entries.`,
      confirmLabel: 'Verify & Restore Backup',
      variant: 'danger',
      onConfirm: async () => {
        setBusyDrive(true);
        setDriveError(null);
        try {
          const payload = await downloadMasterBackupFromDrive(
            driveAccessToken,
            connectedEmail
          );
          if (!payload) {
            setDriveStatus('No Master_Backup_DRC.json found in Drive yet.');
            return;
          }
          await restoreErpBackupBundle(payload);
          await restoreLogisticsBackupBundle(payload);
          const partiesList = (payload.parties as Party[]) || [];
          playVerifiedBeep();
          setDriveStatus(
            `SHA-256 Verified & Union-Restored full ERP snapshot (${partiesList.length} party records synced).`
          );
        } catch (err) {
          playAlertBeep();
          setDriveError(err instanceof Error ? err.message : 'Restore failed');
        } finally {
          setBusyDrive(false);
        }
      },
    });
  };

  const handleDownloadLocalJson = async () => {
    const sealed = await sealBackupPayloadWithSha256(
      buildCompleteVaultBundle(),
      connectedEmail || MASTER_ADMIN_EMAIL
    );
    setLastSealHex(sealed.sha256);
    const blob = new Blob([JSON.stringify(sealed.sealedPayload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Master_Backup_DRC_${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    playVerifiedBeep();
    setDriveStatus(
      `Exported SHA-256 sealed local backup (${sealed.sha256.slice(0, 12)}… · ${sealed.recordCount} records).`
    );
  };

  const handleImportLocalJsonFile = async (file: File | undefined) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'json_backup');
    if (!uploadCheck.valid || isBlockedDangerousFileName(file.name)) {
      playAlertBeep();
      setDriveError(
        uploadCheck.reason ||
          `Blocked unsafe file "${file.name}". Executables/scripts (.exe, .bat, .vbs, .js) are strictly prohibited.`
      );
      return;
    }
    setBusyDrive(true);
    setDriveError(null);
    try {
      let parsed: Record<string, unknown>;
      if (file.name.toLowerCase().endsWith('.gz') && typeof DecompressionStream !== 'undefined') {
        const stream = file.stream().pipeThrough(new DecompressionStream('gzip'));
        const text = await new Response(stream).text();
        parsed = JSON.parse(text) as Record<string, unknown>;
      } else {
        const text = await file.text();
        parsed = JSON.parse(text) as Record<string, unknown>;
      }
      const check = await verifyBackupPayloadSha256(parsed);
      if (check.hasSeal && !check.valid) {
        playAlertBeep();
        setDriveError(check.reason || 'Blocked tampered backup: SHA-256 mismatch.');
        return;
      }
      await restoreErpBackupBundle(parsed);
      await restoreLogisticsBackupBundle(parsed);
      playVerifiedBeep();
      setDriveStatus(
        `Imported & SHA-256 Verified "${file.name}" via Append-Only Union Merge${check.hasSeal ? ` (${check.expectedSha256?.slice(0, 12)}…)` : ''}.`
      );
    } catch (err) {
      playAlertBeep();
      setDriveError(err instanceof Error ? err.message : 'Failed to parse JSON/GZ backup file.');
    } finally {
      setBusyDrive(false);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriveError(null);
    const cleanCode = staffCode.trim().toUpperCase();
    const cleanName = staffName.trim();
    const cleanPwd = staffPin.trim();
    if (!cleanCode || !cleanName || cleanPwd.length < 4) {
      setDriveError('Please enter Staff User ID, Full Name, and Password (at least 4 characters).');
      return;
    }
    if (cleanCode === 'ADMIN') {
      setDriveError('User ID "admin" is reserved for Master Admin.');
      return;
    }
    if (staffAccounts.some((s) => s.staffCode.toLowerCase() === cleanCode.toLowerCase())) {
      setDriveError(`Staff User ID "${cleanCode}" already exists. Choose a unique User ID.`);
      return;
    }

    await upsertDocument(
      'staff_accounts',
      makeSafeDocId('staff'),
      {
        staffCode: cleanCode,
        displayName: cleanName,
        role: staffRole,
        branchCode: staffBranch,
        pinHash: cleanPwd,
        active: true,
        permissions: staffPerms,
        bankName: staffBankName.trim(),
        bankAccountNo: staffBankAcc.trim(),
        bankIfsc: staffBankIfsc.trim().toUpperCase(),
        upiId: staffUpi.trim(),
        ownerUid,
      },
      true
    );
    setStaffName('');
    setStaffBankName('');
    setStaffBankAcc('');
    setStaffBankIfsc('');
    setStaffUpi('');
    setStaffCode(`DRC-STF-${String(staffAccounts.length + 2).padStart(2, '0')}`);
    setDriveStatus(
      `Created Staff User ID ${cleanCode} (Branch: ${staffBranch}) — ready to sign in on Windows & Android.`
    );
  };

  const handleStaffOperatorLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const match = staffAccounts.find(
      (s) =>
        s.active &&
        s.staffCode.toLowerCase() === loginCode.trim().toLowerCase() &&
        s.pinHash === loginPin.trim()
    );
    if (!match) {
      setLoginMsg('Invalid User ID, Password, or account is disabled.');
      return;
    }
    onSwitchStaffSession(match);
    setLoginMsg(
      `Switched active operator to ${match.displayName} (${match.role} · ${match.branchCode || 'ALL'}).`
    );
    setLoginCode('');
    setLoginPin('');
  };

  const handleSaveCompanySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriveError(null);
    if (compState.gstin.trim()) {
      const gstChk = validateIndianGstin(compState.gstin);
      if (!gstChk.valid) {
        playAlertBeep();
        setDriveError(`Company GSTIN Invalid: ${gstChk.error}`);
        return;
      }
    }
    for (const br of compState.branches || []) {
      if (br.gstin && br.gstin.trim()) {
        const brChk = validateIndianGstin(br.gstin);
        if (!brChk.valid) {
          playAlertBeep();
          setDriveError(`Branch ${br.branchCode || br.branchName} GSTIN Invalid: ${brChk.error}`);
          return;
        }
      }
    }
    const mergedFys = Array.from(
      new Set([...PRECREATED_FYS, ...(compState.availableFys || []), normalizeFyLabel(compState.currentFy)])
    );
    const cleanBankApi =
      compState.bankApiConfig &&
      (compState.bankApiConfig.enabled ||
        compState.bankApiConfig.providerName ||
        compState.bankApiConfig.apiKey ||
        compState.bankApiConfig.clientId)
        ? {
            enabled: Boolean(compState.bankApiConfig.enabled),
            providerName: compState.bankApiConfig.providerName || '',
            apiKey: compState.bankApiConfig.apiKey || '',
            clientId: compState.bankApiConfig.clientId || '',
            webhookSecret: compState.bankApiConfig.webhookSecret || '',
          }
        : undefined;

    await saveSettingsDocument(
      'company',
      {
        companyName: compState.companyName,
        tagline: compState.tagline,
        address: compState.address,
        pan: compState.pan,
        gstin: compState.gstin,
        msme: compState.msme,
        hsn: compState.hsn,
        phones: compState.phones,
        email: compState.email,
        bankName: compState.bankName,
        bankBranch: compState.bankBranch,
        accountNo: compState.accountNo,
        ifsc: compState.ifsc,
        swift: compState.swift,
        upiId: compState.upiId || '',
        bankAccounts: compState.bankAccounts || [],
        branches: compState.branches || [],
        ...(compState.whatsappCloud ? { whatsappCloud: compState.whatsappCloud } : {}),
        ...(cleanBankApi ? { bankApiConfig: cleanBankApi } : {}),
        ...(Array.isArray(compState.kycVault) ? { kycVault: compState.kycVault } : {}),
        ...(compState.kycVaultPinEnabled !== undefined
          ? { kycVaultPinEnabled: Boolean(compState.kycVaultPinEnabled) }
          : {}),
        ...(compState.last90DayAutoFixAt ? { last90DayAutoFixAt: compState.last90DayAutoFixAt } : {}),
        currentFy: normalizeFyLabel(compState.currentFy),
        availableFys: mergedFys,
        fyOpeningBalances: compState.fyOpeningBalances || {},
        customStampDataUrl: compState.customStampDataUrl || '',
        panCardPhotoDataUrl: compState.panCardPhotoDataUrl || '',
        logoDataUrl: compState.logoDataUrl || '',
        watermarkDataUrl: compState.watermarkDataUrl || '',
        bholeBabaPhotoDataUrl: compState.bholeBabaPhotoDataUrl || '',
        khatuShyamPhotoDataUrl: compState.khatuShyamPhotoDataUrl || '',
        driveRootFolder: (compState.driveRootFolder || 'Dolphin_Road_Carriers_ERP').trim(),
        defaultVoiceLang: compState.defaultVoiceLang || 'en',
        backgroundAiEnabled: Boolean(compState.backgroundAiEnabled),
        masterSystemEnabled: compState.masterSystemEnabled !== false,
        lastSavedNoLock: compState.lastSavedNoLock !== false,
        autoLockMasterBlocks: Boolean(compState.autoLockMasterBlocks),
        taxSlabs:
          Array.isArray(compState.taxSlabs) && compState.taxSlabs.length > 0
            ? compState.taxSlabs
            : [0, 5, 12, 18],
        quotationCustomTerms: compState.quotationCustomTerms || '',
        declarationCustomTerms: compState.declarationCustomTerms || '',
        ...(compState.serialConfig ? { serialConfig: compState.serialConfig } : {}),
        autoLockMinutes: Number(compState.autoLockMinutes ?? 5),
        lockSourceInspection: compState.lockSourceInspection !== false,
        ...(compState.dropdownMaster ? { dropdownMaster: compState.dropdownMaster } : {}),
        ownerUid,
      },
      hasCustomSettings
    );
    setDriveStatus('Company, Multi-Bank Accounts, Bank API, UPI QR, Branches, Branding, Serials & Security Settings saved cleanly.');
  };

  const handleAddBankAccount = () => {
    const newBank: CompanyBankAccount = {
      id: makeSafeDocId('bank'),
      bankName: compState.bankName || 'Punjab National Bank',
      accountName: `Bank Account ${(compState.bankAccounts?.length || 0) + 1}`,
      accountNo: '',
      ifsc: '',
      branch: compState.bankBranch || 'Kolkata',
      upiId: compState.upiId || '',
      swift: '',
      isDefault: (compState.bankAccounts?.length || 0) === 0,
    };
    setCompState((prev) => ({
      ...prev,
      bankAccounts: [...(prev.bankAccounts || []), newBank],
    }));
  };

  const handleAddBranchOffice = () => {
    const newBranch: CompanyBranchOffice = {
      id: makeSafeDocId('br'),
      branchCode: `BR-${String((compState.branches?.length || 0) + 1).padStart(2, '0')}`,
      branchName: 'New Branch Office',
      address: '',
      phone: '',
      gstin: '',
    };
    setCompState((prev) => ({
      ...prev,
      branches: [...(prev.branches || []), newBranch],
    }));
  };

  const handleRunManualAutoFix = () => {
    const summary = runSystemAutoFixAndClean({
      parties: allData.parties,
      consignmentCount: allData.consignments.length,
      invoiceCount: allData.invoices.length,
      lorryHireCount: allData.lorryHires.length,
    });
    setCompState((prev) => ({ ...prev, last90DayAutoFixAt: summary.ranAt }));
    setDriveStatus(
      `90-Day Auto-Fix & Thermal Memory Cooling Complete (${summary.checksumHash}): Cleared ${summary.cooledBlobUrls} blob cache handle(s) and ${summary.clearedScratchKeys} temp keys. 100% accounting data intact.`
    );
  };

  const handleUploadStamp = (file: File | undefined) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'image_only');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveError(uploadCheck.reason || 'Unsupported Stamp image blocked by DRC Security.');
      return;
    }
    setDriveError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 320;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(40, Math.round(img.width * scale));
        const h = Math.max(40, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const pngDataUrl = canvas.toDataURL('image/png');
        setCompState((prev) => ({ ...prev, customStampDataUrl: pngDataUrl }));
        setDriveStatus('Company Stamp & Digital Signature loaded — click "Save Company Settings" to apply across all Bills, Bilty (LR) & Quotations.');
      };
      img.onerror = () => setDriveError('Could not read the selected Stamp image file.');
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleUploadPanCard = (file: File | undefined) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'image_only');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveError(uploadCheck.reason || 'Unsupported PAN Card image blocked by DRC Security.');
      return;
    }
    setDriveError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 680;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(120, Math.round(img.width * scale));
        const h = Math.max(80, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let quality = 0.86;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 435000 && quality > 0.35) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        setCompState((prev) => ({ ...prev, panCardPhotoDataUrl: dataUrl.slice(0, 439500) }));
        setDriveStatus('Proprietor PAN Card photo loaded — click "Save Company Settings" to embed on right side of all Section 194C Declarations.');
      };
      img.onerror = () => setDriveError('Could not read the selected PAN Card image file.');
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleUploadBrandImage = (
    field: 'logoDataUrl' | 'watermarkDataUrl',
    label: string,
    maxSide: number,
    file: File | undefined
  ) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'image_only');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveError(uploadCheck.reason || `Unsupported ${label} image blocked by DRC Security.`);
      return;
    }
    setDriveError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(48, Math.round(img.width * scale));
        const h = Math.max(48, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > 435000) {
          let quality = 0.85;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          while (dataUrl.length > 435000 && quality > 0.35) {
            quality -= 0.1;
            dataUrl = canvas.toDataURL('image/jpeg', quality);
          }
        }
        setCompState((prev) => ({ ...prev, [field]: dataUrl.slice(0, 439500) }));
        setDriveStatus(`${label} loaded cleanly — click "Save Company Settings" to apply across all PDFs & headers.`);
      };
      img.onerror = () => setDriveError(`Could not read the selected ${label} image file.`);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleUploadSacredPhoto = (
    field: 'bholeBabaPhotoDataUrl' | 'khatuShyamPhotoDataUrl',
    deityLabel: string,
    file: File | undefined
  ) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'image_only');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveError(uploadCheck.reason || `Unsupported ${deityLabel} image blocked by DRC Security.`);
      return;
    }
    setDriveError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const maxSide = 256;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(48, Math.round(img.width * scale));
        const h = Math.max(48, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const jpgDataUrl = canvas.toDataURL('image/jpeg', 0.88);
        const nextComp = {
          ...compState,
          [field]: jpgDataUrl,
          availableFys: fyChoices,
          ownerUid,
        };
        setCompState(nextComp);
        await saveSettingsDocument('company', nextComp as Record<string, unknown>, hasCustomSettings);
        setDriveStatus(`Updated ${deityLabel} header portrait cleanly and saved to Settings.`);
      };
      img.onerror = () => setDriveError(`Could not read the selected ${deityLabel} image file.`);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleResetSacredPhoto = async (
    field: 'bholeBabaPhotoDataUrl' | 'khatuShyamPhotoDataUrl',
    deityLabel: string
  ) => {
    const nextComp = {
      ...compState,
      [field]: '',
      availableFys: fyChoices,
      ownerUid,
    };
    setCompState(nextComp);
    await saveSettingsDocument('company', nextComp as Record<string, unknown>, hasCustomSettings);
    setDriveStatus(`Restored default sacred artwork for ${deityLabel}.`);
  };

  const handleAddFutureFy = async () => {
    const clean = normalizeFyLabel(newFyInput);
    if (!clean) return;
    const nextFys = Array.from(new Set([...fyChoices, clean]));
    setCompState((prev) => ({ ...prev, availableFys: nextFys }));
    await saveSettingsDocument(
      'company',
      {
        ...compState,
        availableFys: nextFys,
        ownerUid,
      },
      hasCustomSettings
    );
    onSelectFy(clean);
    setDriveStatus(`Created and switched to ${clean}.`);
  };

  const handleExcelFileSelected = async (file: File | undefined) => {
    if (!file) return;
    const uploadCheck = validateSafeUploadFile(file, 'spreadsheet');
    if (!uploadCheck.valid) {
      playAlertBeep();
      setDriveError(uploadCheck.reason || 'Unsupported file type blocked. Upload .xlsx, .xls, or .csv only.');
      return;
    }
    setDriveError(null);
    setDriveStatus(null);
    try {
      const res = await parseExcelOrCsvFile({
        file,
        entityType: importEntity,
        targetFy: importTargetFy,
        ownerUid,
        branchCode: 'KOL-HQ',
        staffCode: adminUserId || 'ADMIN',
      });
      setParsedImport({ ...res, fileName: file.name });
    } catch (err) {
      setParsedImport(null);
      setDriveError(err instanceof Error ? err.message : 'Failed to parse Excel / CSV file.');
    }
  };

  const handleConfirmBulkImport = async () => {
    if (!parsedImport || parsedImport.records.length === 0) return;
    setImporting(true);
    setDriveError(null);
    try {
      const count = await bulkUpsertDocuments(importEntity, parsedImport.records);
      setDriveStatus(
        `Successfully imported ${count} ${importEntity} records into ${importTargetFy} from "${parsedImport.fileName}".`
      );
      setParsedImport(null);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setImporting(false);
    }
  };

  const closingPreview = useMemo(
    () =>
      computeFyClosingBalances({
        sourceFy: carrySourceFy,
        parties: allData.parties,
        invoices: allData.invoices,
        lorryHires: allData.lorryHires,
        transactions: allData.transactions,
        consignments: allData.consignments,
        company: compState,
      }),
    [carrySourceFy, allData, compState]
  );

  const handleCarryForwardBalances = () => {
    const normTarget = normalizeFyLabel(carryTargetFy);
    onShowConfirm({
      title: `Carry Forward ${carrySourceFy} → ${normTarget}?`,
      description: `Copies computed closing balances for ${closingPreview.rows.length} parties, Cash (₹${formatINR(closingPreview.cashClosing)}), and PNB Bank (₹${formatINR(closingPreview.bankClosing)}) from ${carrySourceFy} into ${normTarget} Opening Balances.`,
      confirmLabel: `Carry Forward to ${normTarget}`,
      onConfirm: async () => {
        const nextOpenings = {
          ...(compState.fyOpeningBalances || {}),
          [normTarget]: closingPreview.carryForwardMap,
        };
        setCompState((prev) => ({ ...prev, fyOpeningBalances: nextOpenings }));
        await saveSettingsDocument(
          'company',
          {
            ...compState,
            fyOpeningBalances: nextOpenings,
            availableFys: fyChoices,
            ownerUid,
          },
          hasCustomSettings
        );
        setDriveStatus(
          `Carried forward ${closingPreview.rows.length} party, Cash & Bank closing balances from ${carrySourceFy} into ${normTarget} Opening Balances.`
        );
      },
    });
  };

  const handleUpdateMasterAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriveError(null);
    setDriveStatus(null);
    setAdminSaving(true);
    try {
      const updatedSession = await updateMasterAdminCredentials({
        currentPassword: adminCurrentPwd,
        newUserId: adminNewId,
        newPassword: adminNewPwd,
      });
      onUpdateAdminSession(updatedSession);
      setAdminCurrentPwd('');
      setAdminNewPwd('');
      setDriveStatus(
        `Master Admin credentials updated cleanly! New User ID: ${updatedSession.userId}.`
      );
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : 'Failed to update Master Admin credentials.'
      );
    } finally {
      setAdminSaving(false);
    }
  };

  const handleCheckForUpdates = async () => {
    setDriveError(null);
    const info = await checkForUpdatesNow(true);
    setDriveStatus(info.message);
  };

  const effectiveStates = useMemo(
    () => getEffectiveDropdownList(compState, 'states'),
    [compState]
  );

  const activeDropdownItems = useMemo(() => {
    if (ddTab === 'creditDays') return [];
    const raw =
      ddTab === 'districts'
        ? getEffectiveDistrictsForState(compState, ddSelectedState)
        : getEffectiveDropdownList(compState, ddTab);
    const q = ddSearch.trim().toLowerCase();
    return q ? raw.filter((item) => item.toLowerCase().includes(q)) : raw;
  }, [compState, ddTab, ddSelectedState, ddSearch]);

  const activeCreditPresets = useMemo(
    () => getEffectiveCreditDayPresets(compState),
    [compState]
  );

  const handleDdAddItem = async () => {
    const val = ddNewItem.trim();
    if (!val) return;
    if (ddTab === 'districts') {
      await upsertDistrictItem(ownerUid, compState, ddSelectedState, { type: 'add', value: val });
    } else if (ddTab !== 'creditDays') {
      await addDropdownItem(ownerUid, compState, ddTab, val);
    }
    setDdNewItem('');
    setDriveStatus(`Added "${val}" to Dropdown Master (synced live for all branches).`);
  };

  const handleDdSaveEdit = async (oldVal: string) => {
    const clean = ddEditingText.trim();
    if (!clean) return;
    if (ddTab === 'districts') {
      await upsertDistrictItem(ownerUid, compState, ddSelectedState, {
        type: 'edit',
        oldValue: oldVal,
        newValue: clean,
      });
    } else if (ddTab !== 'creditDays') {
      await editDropdownItem(ownerUid, compState, ddTab, oldVal, clean);
    }
    setDdEditingItem(null);
    setDdEditingText('');
    setDriveStatus(`Updated "${oldVal}" → "${clean}".`);
  };

  const handleDdDeleteItem = async (targetVal: string) => {
    if (ddTab === 'districts') {
      await upsertDistrictItem(ownerUid, compState, ddSelectedState, {
        type: 'delete',
        value: targetVal,
      });
    } else if (ddTab !== 'creditDays') {
      await deleteDropdownItem(ownerUid, compState, ddTab, targetVal);
    }
    setDriveStatus(`Removed "${targetVal}" from Dropdown Master.`);
  };

  const handleDdResetCategory = () => {
    if (ddTab === 'creditDays' || ddTab === 'districts') return;
    onShowConfirm({
      title: 'Reset Dropdown List to All-India Defaults?',
      description: 'Restores the official built-in All-India entries for this category across all branches.',
      confirmLabel: 'Reset Defaults',
      onConfirm: async () => {
        await resetDropdownCategory(ownerUid, compState, ddTab);
        setDriveStatus('Restored built-in All-India defaults.');
      },
    });
  };

  const handleAddCreditPreset = async () => {
    const num = Math.round(Number(ddNewCreditDay));
    if (!Number.isFinite(num) || num <= 0 || num > 365) return;
    await updateCreditDayPresets(ownerUid, compState, [...activeCreditPresets, num]);
    setDdNewCreditDay('');
    setDriveStatus(`Added ${num} Days Credit preset.`);
  };

  const handleRemoveCreditPreset = async (days: number) => {
    const next = activeCreditPresets.filter((d) => d !== days);
    await updateCreditDayPresets(ownerUid, compState, next.length > 0 ? next : [10, 15, 20, 30]);
    setDriveStatus(`Removed ${days} Days preset.`);
  };

  const staffColumns: TableColumn<StaffAccount>[] = useMemo(
    () => [
      {
        key: 'staffCode',
        header: 'User ID',
        cellClassName: 'font-mono-num font-bold text-blue-800 whitespace-nowrap',
        render: (s) => s.staffCode,
      },
      {
        key: 'displayName',
        header: 'Name & Bank / UPI',
        cellClassName: 'font-medium',
        render: (s) => (
          <div>
            <div className="font-bold text-slate-900">{s.displayName}</div>
            {(s.bankAccountNo || s.upiId) && (
              <div className="text-[10px] font-mono-num text-slate-500">
                {s.bankAccountNo ? `${s.bankName || 'Bank'} A/c ${s.bankAccountNo}` : ''}
                {s.upiId ? ` · UPI: ${s.upiId}` : ''}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'branchCode',
        header: 'Branch',
        render: (s) => (
          <div className="min-w-[115px]">
            <SearchableSelect
              ariaLabel={`Branch for ${s.staffCode}`}
              value={s.branchCode || 'ALL'}
              onChange={(val) => upsertDocument('staff_accounts', s.id, { branchCode: val }, false)}
              options={BRANCH_OPTIONS.map((b) => ({ value: b, label: b }))}
              triggerClassName="!py-1 !text-[11px] !font-semibold"
              searchPlaceholder="Search branch..."
            />
          </div>
        ),
      },
      { key: 'role', header: 'Role', render: (s) => s.role },
      {
        key: 'pinHash',
        header: 'Password',
        cellClassName: 'whitespace-nowrap',
        render: (s) => {
          const isEditing = editingPwdId === s.id;
          const isRevealed = Boolean(revealedStaffIds[s.id]);
          if (isEditing) {
            return (
              <div className="inline-flex items-center gap-1">
                <input
                  type="text"
                  value={editingPwdValue}
                  onChange={(e) => setEditingPwdValue(e.target.value)}
                  className="w-24 px-1.5 py-0.5 rounded border border-blue-400 text-[11px] font-mono-num"
                  placeholder="New pwd"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (editingPwdValue.trim().length < 4) return;
                    await upsertDocument(
                      'staff_accounts',
                      s.id,
                      { pinHash: editingPwdValue.trim() },
                      false
                    );
                    setEditingPwdId(null);
                    setEditingPwdValue('');
                    setDriveStatus(`Updated password for ${s.staffCode}.`);
                  }}
                  className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                >
                  Save
                </button>
              </div>
            );
          }
          return (
            <div className="inline-flex items-center gap-1.5 font-mono-num text-[11px]">
              <span>{isRevealed ? s.pinHash : '••••'}</span>
              <button
                type="button"
                onClick={() =>
                  setRevealedStaffIds((prev) => ({ ...prev, [s.id]: !prev[s.id] }))
                }
                className="p-0.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                title={isRevealed ? 'Hide password' : 'Show password'}
              >
                {isRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingPwdId(s.id);
                  setEditingPwdValue(s.pinHash || '');
                }}
                className="p-0.5 text-blue-700 hover:text-blue-900 cursor-pointer"
                title="Change password"
              >
                <KeyRound className="w-3 h-3" />
              </button>
            </div>
          );
        },
      },
      {
        key: 'permissions',
        header: 'Permissions',
        cellClassName: 'text-[11px] text-slate-600 max-w-xs truncate',
        render: (s) => (s.permissions || []).join(', '),
      },
      {
        key: 'active',
        header: 'Status',
        render: (s) => (
          <button
            type="button"
            onClick={() => upsertDocument('staff_accounts', s.id, { active: !s.active }, false)}
            className={`font-bold cursor-pointer ${
              s.active ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {s.active ? 'Active' : 'Disabled'}
          </button>
        ),
      },
      {
        key: 'actions',
        header: 'Action',
        headerClassName: 'text-right',
        cellClassName: 'text-right space-x-1 whitespace-nowrap',
        render: (s) => (
          <>
            {s.active && (
              <button
                type="button"
                onClick={() => onSwitchStaffSession(s)}
                className="px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-semibold cursor-pointer"
              >
                Use ID
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onShowConfirm({
                  title: `Delete Staff Account ${s.staffCode}?`,
                  description: `Revoke access for ${s.displayName}?`,
                  confirmLabel: 'Delete',
                  variant: 'danger',
                  onConfirm: () => removeDocument('staff_accounts', s.id),
                })
              }
              className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-600 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        ),
      },
    ],
    [onShowConfirm, onSwitchStaffSession, editingPwdId, editingPwdValue, revealedStaffIds]
  );

  return (
    <div className="space-y-4">
      <input
        ref={autoCollectFolderRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        className="hidden"
        onChange={(e) => {
          void handleAutoCollectSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={kurvfpFy2526Ref}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        className="hidden"
        onChange={(e) => {
          void handleAutoCollectSelected(e.target.files, 'FY 2025-26');
          e.target.value = '';
        }}
      />
      <input
        ref={kurvfpFy2627Ref}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        className="hidden"
        onChange={(e) => {
          void handleAutoCollectSelected(e.target.files, 'FY 2026-27');
          e.target.value = '';
        }}
      />
      <input
        ref={autoCollectFilesRef}
        type="file"
        multiple
        accept=".dbf,.fpt,.dbt,.xlsx,.xls,.csv"
        className="hidden"
        onChange={(e) => {
          void handleAutoCollectSelected(e.target.files);
          e.target.value = '';
        }}
      />
      {driveStatus && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{driveStatus}</span>
        </div>
      )}
      {driveError && (
        <div className="px-4 py-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{driveError}</span>
        </div>
      )}

      {mode === 'backup' && (!isMasterAdmin || !vaultUnlocked) && (
        <div className="bg-white rounded-xl border-2 border-amber-300 shadow-sm p-6 max-w-lg mx-auto space-y-4 text-xs">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Backup &amp; Restore Vault Locked (Master Admin PIN + 2FA OTP)
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Drive Sync &amp; Restore locked strictly to{' '}
                <strong className="font-mono-num text-[#0D47A1]">{MASTER_ADMIN_EMAIL}</strong>.
              </p>
            </div>
          </div>

          {!isMasterAdmin ? (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold">
              Only Master Admin can unlock Backup / Restore. Contact your Administrator.
            </div>
          ) : (
            <form onSubmit={handleUnlockVaultSubmit} className="space-y-3">
              {vaultGateError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 font-bold">
                  {vaultGateError}
                </div>
              )}

              <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-extrabold text-blue-950">Step 1: 2FA Security OTP Challenge</div>
                  {vaultOtpChallenge ? (
                    <div className="text-[11px] text-blue-900 mt-0.5">
                      Active Authenticator Code:{' '}
                      <span className="px-2 py-0.5 rounded bg-blue-900 text-amber-300 font-mono-num font-extrabold tracking-widest">
                        {vaultOtpChallenge.code}
                      </span>{' '}
                      (valid 5 mins)
                    </div>
                  ) : (
                    <div className="text-[11px] text-blue-800">
                      Click button to issue a fresh 6-digit 2FA OTP challenge.
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleRequestVaultOtp}
                  className="px-3 py-1.5 rounded-lg bg-[#0D47A1] hover:bg-blue-800 text-white font-bold cursor-pointer"
                >
                  {vaultOtpChallenge ? 'Regenerate 2FA OTP' : 'Generate 2FA OTP'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Master Admin PIN (Default: 1234)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    value={vaultPinInput}
                    onChange={(e) => setVaultPinInput(e.target.value)}
                    placeholder="Enter Admin PIN"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    6-Digit 2FA OTP Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={vaultOtpInput}
                    onChange={(e) => setVaultOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit OTP"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono-num tracking-widest"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold cursor-pointer"
              >
                Verify Master Admin PIN + 2FA OTP &amp; Unlock Vault
              </button>
            </form>
          )}
        </div>
      )}

      {mode === 'backup' && isMasterAdmin && vaultUnlocked && (
        <div className="space-y-4">
          {/* PART B Security Strip: Live Auto-Backup, SHA-256 Seal, Account Lock & New-Device Guard */}
          <div className="bg-gradient-to-r from-slate-900 via-[#0B3B8C] to-emerald-900 text-white rounded-xl border border-emerald-400/50 p-4 shadow-sm space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500 text-slate-950 font-extrabold">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Live Auto-Backup Active (3s)
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-bold ${
                    isDriveEmailAuthorized
                      ? 'bg-emerald-400/20 border border-emerald-300 text-emerald-100'
                      : 'bg-amber-400/20 border border-amber-300 text-amber-100'
                  }`}
                >
                  Drive Account Lock: {MASTER_ADMIN_EMAIL}
                </span>
                <span className="px-2 py-1 rounded bg-white/10 font-mono-num text-[11px]">
                  Blocker: .exe/.bat/.vbs/.js Blocked
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onManualSyncNow && (
                  <button
                    type="button"
                    disabled={busyDrive}
                    onClick={() => void onManualSyncNow()}
                    className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold cursor-pointer disabled:opacity-60"
                  >
                    Sync Union Merge Now
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    lockBackupVault();
                    setVaultUnlocked(false);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white font-bold cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Vault
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-blue-100">
              <span>
                Latest SHA-256 Seal:{' '}
                <strong className="font-mono-num text-amber-300">
                  {autoBackupInfo?.sha256 || lastSealHex
                    ? `${(autoBackupInfo?.sha256 || lastSealHex).slice(0, 24)}…`
                    : 'Auto-generated on next save or backup'}
                </strong>{' '}
                · Daily Snapshot: <strong className="font-mono-num text-white">{dailySnapshotName}</strong>
              </span>
              {autoBackupInfo?.lastBackedUpAt && (
                <span className="font-mono-num text-emerald-200">
                  Last Auto-Backup: {new Date(autoBackupInfo.lastBackedUpAt).toLocaleTimeString()} (
                  {autoBackupInfo.recordCount ?? 0} records)
                </span>
              )}
            </div>
            {deviceTrust?.isNewDevice && (
              <div className="p-2.5 rounded-lg bg-red-600/90 border border-red-300 flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold">
                  New-Device Security Alert: Unrecognized device {deviceTrust.deviceLabel} [{deviceTrust.deviceId}] detected.
                </span>
                {onAcknowledgeNewDevice && (
                  <button
                    type="button"
                    onClick={onAcknowledgeNewDevice}
                    className="px-2.5 py-1 rounded bg-white text-red-900 font-extrabold cursor-pointer"
                  >
                    Trust This Device
                  </button>
                )}
              </div>
            )}
          </div>
          {/* One-Click Total VFP Folder (.DBF) & Bank PNB Excel Importer (Phase 1) */}
          <div className="bg-white rounded-xl border border-blue-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0F3D7A] to-[#1D4ED8] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <FolderArchive className="w-5 h-5 text-amber-300 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold">
                    One-Click Total VFP Folder (.DBF + .FPT / .DBT) &amp; Bank PNB Excel Importer
                  </h3>
                  <p className="text-[11px] text-blue-100">
                    Reads nested VFP folders (0001, 0002, 0003) &amp; .FPT/.DBT memo files by Financial Year — maps PARTY, OWNER, BROKER, VEHICLE, DRIVER, STATION, ITEM, CN, Challan, Purchase Bill, CN/DN, Cost Center &amp; Tax Inv with extra_data preservation
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={autoCollecting || autoCollectImporting}
                  onClick={() => kurvfpFy2526Ref.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <FolderArchive className="w-4 h-4" />
                  {autoCollecting && autoCollectTargetFy === 'FY 2025-26'
                    ? 'Scanning FY 25-26...'
                    : 'Upload FY 2025-26 Data (KURVFP)'}
                </button>
                <button
                  type="button"
                  disabled={autoCollecting || autoCollectImporting}
                  onClick={() => kurvfpFy2627Ref.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <FolderArchive className="w-4 h-4" />
                  {autoCollecting && autoCollectTargetFy === 'FY 2026-27'
                    ? 'Scanning FY 26-27...'
                    : 'Upload FY 2026-27 Data (KURVFP)'}
                </button>
                <button
                  type="button"
                  disabled={autoCollecting || autoCollectImporting}
                  onClick={() => autoCollectFolderRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <FolderArchive className="w-3.5 h-3.5" />
                  {autoCollecting && !autoCollectTargetFy
                    ? 'Scanning VFP Folders...'
                    : 'Upload Auto-FY VFP Folder'}
                </button>
                <button
                  type="button"
                  disabled={autoCollecting || autoCollectImporting}
                  onClick={() => autoCollectFilesRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Select .DBF / Excel Files
                </button>
              </div>
            </div>

            {/* Verified Masters Status Strip & One-Click Restore / Role Hygiene Bar */}
            <div className="px-4 py-2.5 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-emerald-950 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  ✅ Verified Masters: Billing Parties{' '}
                  <span className="font-mono-num text-blue-900">
                    [
                    {
                      allData.parties.filter(
                        (p) =>
                          p.partyType === 'Customer' ||
                          p.partyType === 'Consignor' ||
                          p.partyType === 'Consignee'
                      ).length
                    }
                    ]
                  </span>
                  {' | '}Brokers{' '}
                  <span className="font-mono-num text-indigo-900">
                    [{allData.parties.filter((p) => p.partyType === 'Broker').length}]
                  </span>
                  {' | '}Lorry Owners{' '}
                  <span className="font-mono-num text-amber-900">
                    [{allData.parties.filter((p) => p.partyType === 'TruckOwner').length}]
                  </span>
                  {' | '}Drivers{' '}
                  <span className="font-mono-num text-emerald-900">
                    [{allData.drivers.length}]
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={repairingLegacy}
                  onClick={() => void handleRunLegacyRepair()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60 shadow-xs"
                >
                  <Wrench className="w-3.5 h-3.5 text-amber-300" />
                  {repairingLegacy ? 'Repairing Legacy Data...' : 'Repair & Sync Legacy Data Now'}
                </button>
                <button
                  type="button"
                  disabled={cleaningParties}
                  onClick={() => void handleAutoSortAllDbfRoles()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60 shadow-xs"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {cleaningParties ? 'Sorting...' : '🧹 Auto-Sort All DBF Data to Exact Roles'}
                </button>
                <button
                  type="button"
                  disabled={cleaningParties}
                  onClick={() => void handleRestoreHeadParties()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Users className="w-3.5 h-3.5" />
                  {cleaningParties
                    ? 'Working...'
                    : '👥 Move All HEAD / MARPARTY / Debtors to Billing Customers'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenRawArchiveViewer()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-extrabold cursor-pointer whitespace-nowrap"
                >
                  <Database className="w-3.5 h-3.5 text-amber-300" />
                  📋 Raw DBF Archive Viewer
                </button>
                <button
                  type="button"
                  disabled={cleaningParties}
                  onClick={handleSeparateBrokersFromCustomers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Sync Broker / Owner Tags
                </button>
              </div>
            </div>

            {dbfVerification && (
              <div className="px-4 py-2 bg-blue-50/80 border-b border-blue-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-extrabold text-blue-950 font-mono-num">
                  ✅ Imported {dbfVerification.totalImportedRows} / {dbfVerification.totalActiveRows} Total DBF Rows — {dbfVerification.missedRows} Missed
                  {dbfVerification.deletedFlagRowsSkippedByFoxPro > 0
                    ? ` (${dbfVerification.deletedFlagRowsSkippedByFoxPro} FoxPro *deleted records excluded)`
                    : ''}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {dbfVerification.perFileStats.map((fs) => (
                    <span
                      key={fs.fileName}
                      className="px-2 py-0.5 rounded bg-white border border-blue-200 text-[10px] font-mono-num font-bold text-slate-800"
                    >
                      {fs.fileName}: {fs.importedRows}/{fs.activeRows}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {autoCollectResult && (
              <div className="p-4 space-y-3 bg-blue-50/40 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900">
                      KURVFP Scan Preview ({autoCollectResult.processedFiles.length} data file(s) parsed · Target FY:{' '}
                      <span className="text-blue-800 font-mono-num">
                        {autoCollectResult.forcedTargetFy ||
                          autoCollectTargetFy ||
                          autoCollectResult.detectedFys.join(', ') ||
                          activeFy}
                      </span>
                      )
                    </span>
                    {autoCollectResult.skippedProgramFiles.length > 0 && (
                      <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold text-[11px]">
                        Skipped VFP Program/Index: {autoCollectResult.skippedProgramFiles.length} (.exe/.fxp/.app/.dll/.prg/.cdx/.dbc)
                      </span>
                    )}
                  </div>
                  {autoCollectResult.ignoredScrapFiles.length > 0 && (
                    <span className="px-2.5 py-1 rounded bg-red-100 text-red-800 font-bold text-[11px]">
                      Excluded Scrap: {autoCollectResult.ignoredScrapFiles.join(', ')}
                    </span>
                  )}
                </div>

                {autoCollectResult.folderSummary.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {autoCollectResult.folderSummary.map((fs) => (
                      <span
                        key={`${fs.folder}_${fs.fy}`}
                        className="px-2.5 py-1 rounded bg-blue-100 border border-blue-300 text-blue-950 font-mono-num text-[11px] font-bold"
                      >
                        Folder {fs.folder} → {fs.fy} ({fs.fileCount} files, {fs.activeRows} rows)
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-11 gap-2">
                  {[
                    {
                      label: 'Billing Parties',
                      val: autoCollectResult.parties.filter((p) => p.partyType === 'Customer').length,
                    },
                    { label: 'Brokers', val: autoCollectResult.brokersAddedCount },
                    {
                      label: 'Lorry Owners',
                      val: autoCollectResult.parties.filter((p) => p.partyType === 'TruckOwner').length,
                    },
                    { label: 'Stations', val: autoCollectResult.destinations.length },
                    { label: 'Materials (ITEM)', val: autoCollectResult.materials.length },
                    { label: 'Vehicles', val: autoCollectResult.vehicles.length },
                    { label: 'Drivers', val: autoCollectResult.drivers.length },
                    { label: 'CN / Bilty', val: autoCollectResult.consignments.length },
                    { label: 'Bills (BILMAST/INV)', val: autoCollectResult.invoices.length },
                    { label: 'Ledger (TRN/VOUCH)', val: autoCollectResult.transactions.length },
                    {
                      label: 'PTL / Log / Courier',
                      val:
                        autoCollectResult.logisticsParties.length +
                        autoCollectResult.logisticsDockets.length +
                        autoCollectResult.logisticsInvoices.length,
                    },
                  ].map((box) => (
                    <div
                      key={box.label}
                      className="p-2 rounded-lg bg-white border border-slate-200 text-center"
                    >
                      <div className="text-[10px] font-semibold text-slate-500">{box.label}</div>
                      <div className="text-base font-extrabold font-mono-num text-blue-900">
                        {box.val}
                      </div>
                    </div>
                  ))}
                </div>

                {(autoCollectResult.unusedScratchFiles.length > 0 || idbScratchFiles.length > 0) && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] text-amber-950">
                      <span className="font-extrabold">
                        Unused Scratch / Temp Files Detected (
                        {autoCollectResult.unusedScratchFiles.length + idbScratchFiles.length}):
                      </span>{' '}
                      <span className="font-mono-num">
                        {[
                          ...autoCollectResult.unusedScratchFiles.map((s) => s.name),
                          ...idbScratchFiles.map((s) => s.name),
                        ]
                          .slice(0, 8)
                          .join(', ')}
                        {autoCollectResult.unusedScratchFiles.length + idbScratchFiles.length > 8 ? '…' : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={cleaningScratch}
                      onClick={() => void handleDeleteAllUnusedScratchFiles()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-700 hover:bg-red-800 text-white font-extrabold text-[11px] cursor-pointer disabled:opacity-60"
                    >
                      <Trash2 className="w-3 h-3" />
                      {cleaningScratch ? 'Deleting...' : 'Delete All Unused Scratch Files'}
                    </button>
                  </div>
                )}

                <div className="text-[11px] text-slate-600">
                  Parsed files:{' '}
                  <span className="font-mono-num text-slate-800">
                    {autoCollectResult.processedFiles.join(', ')}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={autoCollectImporting}
                    onClick={handleConfirmAutoCollectImport}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {autoCollectImporting
                      ? 'Importing to ERP...'
                      : `Confirm & Import ${autoCollectResult.forcedTargetFy || autoCollectTargetFy || 'All Old'} Data`}
                  </button>
                  <button
                    type="button"
                    disabled={autoCollectImporting}
                    onClick={() => {
                      setAutoCollectResult(null);
                      setAutoCollectTargetFy(null);
                    }}
                    className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                  >
                    Cancel Preview
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold">Google Drive Cloud Backup &amp; Account Switcher (GZIP Compact)</h3>
                <p className="text-xs text-blue-100">
                  Connected Gmail: <span className="font-bold">{connectedEmail || 'Not Connected'}</span> ·{' '}
                  {driveAccessToken ? 'Drive OAuth Active' : 'Click Switch / Connect Gmail to grant Drive token'}
                </p>
              </div>
              <button
                type="button"
                onClick={onSwitchGmail}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-[#0D47A1] hover:bg-blue-50 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Switch / Add New Gmail ID
              </button>
            </div>

            <div className="p-4 space-y-4 text-xs">
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="text-slate-700">
                  <span className="font-bold text-slate-900">OAuth Origin Status:</span>{' '}
                  Host <span className="font-mono-num font-bold text-blue-800">{oauthDomain.hostname}</span> · Target Production:{' '}
                  <span className="font-mono-num font-bold text-emerald-700">{VERCEL_APP_DOMAIN}</span>{' '}
                  ({oauthDomain.isAllowlistedHost ? 'Allowlist-Compatible' : 'Add to Firebase Authorized Domains'})
                </div>
                <button
                  type="button"
                  onClick={handleCopyVercelDomain}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 font-bold text-slate-800 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  {copiedDomain ? 'Copied!' : 'Copy dolphin-road-carrier.vercel.app'}
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <p className="font-bold text-slate-900 mb-1.5">
                    Structured Master &amp; FY Folders (inside <code className="font-mono-num text-blue-800">DOLPHIN_ROAD_CARRIERS_MASTER</code>)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                    {[
                      {
                        name: 'Data_Files/',
                        hint: 'FY subfolders newest-first (27-28, 26-27, 25-26...)',
                      },
                      { name: 'Driver/', hint: 'All Driver names & complete KYC/DL details' },
                      { name: 'Owner/', hint: 'All Vehicle Owner names & bank/194C details' },
                      { name: 'Broker/', hint: 'All Broker names & commission/KYC details' },
                      {
                        name: 'Vehicle_Numbers/',
                        hint: 'All Vehicle numbers & RC/Fit/Ins/Permit/PUC',
                      },
                    ].map((sf) => (
                      <div
                        key={sf.name}
                        className="p-2.5 rounded-lg border border-blue-200 bg-blue-50/60 flex items-start gap-2 text-slate-900"
                      >
                        <FolderOpen className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="font-extrabold font-mono-num text-[11px] truncate">
                            {sf.name}
                          </div>
                          <div className="text-[10px] text-slate-600 leading-tight mt-0.5">
                            {sf.hint}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="font-bold text-slate-700 mb-1.5 text-[11px]">
                    Document PDF Archive Folders (Daily 8-File Hygiene)
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {[
                      'LR Copy',
                      'Bills_Invoices',
                      'Quotations',
                      'POD_Scans',
                      'Declarations',
                      'Reports_Ledgers',
                      'Bank_Statements',
                    ].map((folder) => (
                      <div
                        key={folder}
                        className="p-2 rounded-lg border border-slate-200 bg-slate-50 flex items-center gap-1.5 font-semibold text-slate-700 text-[11px]"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate">{folder}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {connectedEmail && !isDriveEmailAuthorized && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-300 text-red-800 font-bold flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Security Lock Alert: Connected Gmail "{connectedEmail}" is NOT authorized. Sync &amp; Restore are locked strictly to {MASTER_ADMIN_EMAIL}.
                  </span>
                  <button
                    type="button"
                    onClick={() => void onSwitchGmail()}
                    className="px-3 py-1 rounded bg-red-700 text-white font-extrabold cursor-pointer"
                  >
                    Switch to {MASTER_ADMIN_EMAIL}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-2.5 pt-2 border-t border-slate-200">
                <input
                  ref={localJsonInputRef}
                  type="file"
                  accept=".json,.gz,application/json,application/gzip"
                  className="hidden"
                  onChange={(e) => {
                    void handleImportLocalJsonFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleBackupToDrive}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <CloudUpload className="w-4 h-4" />
                  1-Click Full Backup (All Folders + SHA-256)
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={() => void handleBackupStructuredFoldersOnly()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-700 hover:bg-sky-800 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <FolderOpen className="w-4 h-4" />
                  Sync {STRUCTURED_DRIVE_FOLDERS.join(' / ')}
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleRestoreFromDrive}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <CloudDownload className="w-4 h-4" />
                  Restore from Google Drive
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleRestoreStructuredFolders}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <CloudDownload className="w-4 h-4" />
                  Restore Structured Folders (FY + Masters)
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={() => void handleUploadDailySnapshot()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <ShieldCheck className="w-4 h-4" />
                  Save {dailySnapshotName}
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleRestoreDailySnapshot}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className="w-4 h-4" />
                  Restore Daily Snapshot
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleRunDailyDriveCleanup}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  <Sparkles className="w-4 h-4" />
                  Clean Junk Files in Drive
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={handleListDriveFiles}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  Refresh Drive Files
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadLocalJson()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Export Sealed Local JSON
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const pack = exportPortableCsvPackZip({
                      activeFy,
                      parties: allData.parties,
                      vehicles: allData.vehicles,
                      drivers: allData.drivers,
                      consignments: allData.consignments,
                      invoices: allData.invoices,
                      lorryHires: allData.lorryHires,
                      transactions: allData.transactions,
                      quotations: allData.quotations,
                      declarations: allData.declarations,
                    });
                    playVerifiedBeep();
                    setDriveStatus(
                      `Exported 50-Year Portable Excel CSV Pack "${pack.fileName}" (${pack.fileCount} UTF-8 BOM CSV files).`
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 font-bold cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  Export Open CSV Pack (.zip)
                </button>
                <button
                  type="button"
                  disabled={busyDrive}
                  onClick={() => localJsonInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-900 font-bold cursor-pointer disabled:opacity-60"
                >
                  <Upload className="w-4 h-4" />
                  Import Local JSON (.json/.gz)
                </button>
              </div>

              {/* Isolated 5-File Business Backup & App Sandbox Vault */}
              <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/50 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-emerald-950 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-700" />
                      <span>
                        App-Only Sandbox Google Drive Vault (5 Isolated Business Files · {activeFy})
                      </span>
                    </div>
                    <p className="text-[11px] text-emerald-900 mt-0.5">
                      Strictly uses <code className="font-mono-num">drive.file</code> scope (zero access to device photos or personal Drive files). Includes inactive folder <strong className="font-mono-num">{INSTALLER_VAULT_FOLDER}</strong>.
                    </p>
                  </div>
                    <button
                      type="button"
                      disabled={busyDrive}
                      onClick={() => void handleUploadIsolated5Files()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 whitespace-nowrap"
                    >
                      <CloudUpload className="w-4 h-4" />
                      Upload All 5 Isolated Drive Files
                    </button>
                  </div>

                  {/* Stage B: Email Lock, Hidden AppData Sandbox, No-Auto-Delete Shield, 2-Way Sync & 3-Page Blueprint PDF */}
                  <div className="p-3 rounded-lg bg-white border border-emerald-200 space-y-2.5 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="font-extrabold text-slate-900">
                          Isolated App Backup Drive:{' '}
                          <span className="font-mono-num text-blue-800">{BACKUP_ISOLATED_DRIVE_EMAIL}</span>{' '}
                          <span className="text-slate-400">|</span>{' '}
                          Official Party Email:{' '}
                          <span className="font-mono-num text-emerald-800">{OFFICIAL_PARTY_EMAIL}</span>
                        </div>
                        <div className="text-slate-600">
                          App-Only Scope: <code className="font-mono-num">drive.file</code> +{' '}
                          <code className="font-mono-num">{DRIVE_APPDATA_SCOPE}</code> ·{' '}
                          <strong className="text-emerald-700">
                            No-Auto-Delete Shield:{' '}
                            {hasLiveCompanyData({
                              parties: allData.parties.length,
                              consignments: allData.consignments.length,
                              invoices: allData.invoices.length,
                              lorryHires: allData.lorryHires.length,
                              transactions: allData.transactions.length,
                            })
                              ? 'LIVE COMPANY DATA PROTECTED'
                              : 'ACTIVE'}
                          </strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyDrive}
                          onClick={async () => {
                            setBusyDrive(true);
                            setDriveError(null);
                            try {
                              const syncRes = await forceTwoWaySyncAndMerge();
                              let appDataMsg = '';
                              if (driveAccessToken) {
                                await uploadAppDataJsonSnapshot({
                                  accessToken: driveAccessToken,
                                  fileName: 'DRC_AppData_State_Snapshot.json',
                                  payload: {
                                    syncedAt: new Date().toISOString(),
                                    fy: activeFy,
                                    counts: {
                                      parties: allData.parties.length,
                                      consignments: allData.consignments.length,
                                      invoices: allData.invoices.length,
                                      lorryHires: allData.lorryHires.length,
                                    },
                                  },
                                });
                                const hiddenList = await listAppDataBackupFiles(driveAccessToken);
                                appDataMsg = ` + synced hidden appDataFolder (${hiddenList.length} sandbox file(s)).`;
                              }
                              playVerifiedBeep();
                              setDriveStatus(
                                `2-Way Timestamp Sync Complete: Flushed ${syncRes.flushedQueue} offline write(s), merged ${syncRes.mergedCollections} collection(s), pushed ${syncRes.pushedLocalRecords} newer local edit(s)${appDataMsg}`
                              );
                            } catch (err) {
                              playAlertBeep();
                              setDriveError(err instanceof Error ? err.message : '2-Way Sync failed.');
                            } finally {
                              setBusyDrive(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-800 hover:bg-blue-900 text-white font-extrabold cursor-pointer disabled:opacity-60"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Force 2-Way Sync &amp; Merge
                        </button>
                        <button
                          type="button"
                          disabled={busyDrive}
                          onClick={async () => {
                            setBusyDrive(true);
                            setDriveError(null);
                            try {
                              const pdf = await generateAppFormatBlueprintPDF(compState, 'p');
                              if (onPreviewPdf) {
                                onPreviewPdf(pdf, 'Reports_Ledgers');
                              } else {
                                downloadPdfDirect(pdf);
                              }
                              if (driveAccessToken) {
                                await uploadBlueprintPdfToDrive(driveAccessToken, pdf.blob);
                                setDriveStatus(
                                  `3-Page DRC_APP_FORMAT_BLUEPRINT.pdf (${pdf.sizeKB} KB) uploaded to Reports_Ledgers & appDataFolder (${BACKUP_ISOLATED_DRIVE_EMAIL}).`
                                );
                              } else {
                                setDriveStatus(`Generated 3-Page DRC_APP_FORMAT_BLUEPRINT.pdf (${pdf.sizeKB} KB).`);
                              }
                              playVerifiedBeep();
                            } catch (err) {
                              playAlertBeep();
                              setDriveError(err instanceof Error ? err.message : 'Blueprint PDF failed.');
                            } finally {
                              setBusyDrive(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold cursor-pointer disabled:opacity-60"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          3-Page App Blueprint PDF &amp; Drive Sync
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                    {[
                      { name: isolatedDriveNames.ftl, desc: 'FTL Business Data (LRs, Bills, Hire, Vouchers)' },
                      { name: isolatedDriveNames.logistics, desc: 'Logistics Business Data (Dockets, Manifests, Bills)' },
                      { name: isolatedDriveNames.ptl, desc: 'PTL Part-Load Data (Isolated)' },
                      { name: isolatedDriveNames.courier, desc: 'Courier & Parcel Data (Isolated)' },
                      { name: isolatedDriveNames.mastersVault, desc: 'All Masters, Parties, Fleet, Drivers & KYC Vault' },
                    ].map((item) => (
                      <div
                        key={item.name}
                        className="p-2.5 rounded-lg bg-white border border-emerald-200 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono-num font-bold text-slate-900 truncate">
                            {item.name}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">{item.desc}</div>
                        </div>
                        <button
                          type="button"
                          disabled={busyDrive}
                          onClick={() => void handleRestoreIsolatedFile(item.name)}
                          className="shrink-0 px-2.5 py-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Restore
                        </button>
                      </div>
                    ))}
                    <div className="p-2.5 rounded-lg bg-slate-100 border border-slate-200 flex items-center gap-2">
                      <FolderArchive className="w-4 h-4 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] font-mono-num font-bold text-slate-700 truncate">
                          {INSTALLER_VAULT_FOLDER}
                        </div>
                        <div className="text-[10px] text-slate-500">Inactive Installer Vault Folder</div>
                      </div>
                    </div>
                  </div>
                </div>
            </div>
          </div>

          {driveFiles.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              <div className="bg-slate-800 text-white px-4 py-2 text-xs font-bold">
                Files in Google Drive ({driveFiles.length})
              </div>
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Folder</th>
                    <th className="py-2 px-3">File Name</th>
                    <th className="py-2 px-3">Size</th>
                    <th className="py-2 px-3">Modified</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {driveFiles.map((f) => (
                    <tr key={f.id}>
                      <td className="py-2 px-3 font-semibold text-blue-800">{f.folderName}</td>
                      <td className="py-2 px-3 font-mono-num">{f.name}</td>
                      <td className="py-2 px-3 font-mono-num">
                        {f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} KB` : '-'}
                      </td>
                      <td className="py-2 px-3 font-mono-num">
                        {f.modifiedTime ? f.modifiedTime.slice(0, 10) : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <SeparateFilesVaultSection
            activeFy={activeFy}
            company={company}
            parties={allData.parties}
            vehicles={allData.vehicles}
            drivers={allData.drivers}
            consignments={allData.consignments}
            invoices={allData.invoices}
            quotations={allData.quotations}
            lorryHires={allData.lorryHires}
            transactions={allData.transactions}
            declarations={allData.declarations}
            onPreviewPdf={
              onPreviewPdf
                ? (res) => onPreviewPdf(res, 'Reports_Ledgers')
                : undefined
            }
          />
          <PdfStoreVaultPanel
            company={company}
            parties={allData.parties}
            logisticsParties={logisticsData?.parties}
            defaultDivision="ALL"
            driveAccessToken={driveAccessToken}
            connectedEmail={connectedEmail}
            onConnectDrive={onSwitchGmail}
            onPreviewPdf={onPreviewPdf}
          />
        </div>
      )}

      {mode === 'settings' && !isMasterAdmin && (
        <div className="bg-white rounded-xl border border-red-200 shadow-sm p-8 text-center space-y-2">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-extrabold text-slate-900">Master Admin Access Only</h3>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            System Settings, User Management, Stamp Upload, Security Auto-Lock, Bulk Import, and
            Bank Details are strictly restricted to Master Admin.
          </p>
        </div>
      )}

      {mode === 'settings' && isMasterAdmin && (
        <div className="space-y-4">
          {/* App Updates & 25-Year Durability Version Sync Engine */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-slate-800 to-slate-900 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <RefreshCw className={`w-4 h-4 text-emerald-400 ${versionInfo.checking ? 'animate-spin' : ''}`} />
                <span>App Updates, Silent Auto-Update &amp; Offline Durability Engine</span>
              </div>
              <span className="text-[11px] font-mono-num text-emerald-300 font-semibold">
                v{versionInfo.appVersion}
              </span>
            </div>
            <div className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="space-y-1">
                <p className="font-bold text-slate-900">
                  Live Version Sync Status: <span className="text-emerald-700">{versionInfo.message}</span>
                </p>
                <p className="text-slate-600">
                  PWA Service Worker (sw.js): <strong>autoUpdate (skipWaiting + clientsClaim + 15s Poll)</strong> &bull; Local
                  Storage: <strong>IndexedDB Multi-MB Mirror</strong> &bull; Server Sync: <strong>SSE Real-Time</strong>
                </p>
                {versionInfo.lastCheckedAt && (
                  <p className="text-[11px] text-slate-500 font-mono-num">
                    Last Checked: {new Date(versionInfo.lastCheckedAt).toLocaleTimeString()}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={versionInfo.checking}
                onClick={handleCheckForUpdates}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${versionInfo.checking ? 'animate-spin' : ''}`} />
                <span>{versionInfo.checking ? 'Checking...' : 'Check for Updates'}</span>
              </button>
            </div>
          </div>

          {/* Android & Windows App Installers + Google Drive Export */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Smartphone className="w-4 h-4 text-emerald-300" />
                <span>Windows Desktop &amp; Android Mobile App (PWA + Google Drive Export)</span>
              </div>
              <span className="text-[11px] text-blue-100 font-semibold">
                {isInstalled
                  ? 'Installed Standalone Mode Active'
                  : 'Official DRC Icon & Offline Sync Ready'}
              </span>
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-emerald-700" />
                  <span>1. Direct Install on Windows PC &amp; Android Phone</span>
                </p>
                <p className="text-slate-600 leading-relaxed">
                  <strong>Android (Chrome):</strong> Tap <strong>Install App</strong> below (or Chrome Menu &#8942; &rarr; <strong>Install App</strong>) for full-screen Android mode with Camera POD Scanner &amp; Offline Sync.
                  <br />
                  <strong>Windows PC (Chrome / Edge):</strong> Click <strong>Install App</strong> to add DRC ERP directly to Desktop &amp; Start Menu.
                </p>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  {onTriggerInstall && !isInstalled && (
                    <button
                      type="button"
                      onClick={() => void onTriggerInstall()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {isInstallable
                        ? 'Install App Now (Windows / Android)'
                        : 'Open Windows / Android Install Guide'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyDrive}
                    onClick={() => void handleBackupStructuredFoldersOnly()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white font-bold cursor-pointer disabled:opacity-60"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    1-Click Drive Backup
                  </button>
                  <button
                    type="button"
                    disabled={busyDrive}
                    onClick={handleRestoreStructuredFolders}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold cursor-pointer disabled:opacity-60"
                  >
                    <CloudDownload className="w-3.5 h-3.5" />
                    1-Click Drive Restore
                  </button>
                </div>
              </div>
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="font-bold text-slate-900 flex items-center gap-1.5">
                  <MonitorDown className="w-4 h-4 text-blue-700" />
                  <span>2. Export DRC_Windows_App &amp; DRC_Android_App to Google Drive</span>
                </p>
                <p className="text-slate-600 leading-relaxed">
                  Saves ready-to-install <code className="font-mono-num font-bold">DRC_Windows_App</code> &amp;{' '}
                  <code className="font-mono-num font-bold">DRC_Android_App</code> manifest bundles and PWABuilder configs into your Google Drive{' '}
                  <code className="font-mono-num">{INSTALLER_VAULT_FOLDER}</code> folder, or open{' '}
                  <a
                    href="https://www.pwabuilder.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-700 font-bold underline"
                  >
                    PWABuilder.com
                  </a>{' '}
                  to compile signed <code className="font-mono-num">.apk</code> / Windows MSIX installers.
                </p>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={exportingAppVault || busyDrive}
                    onClick={() => void handleExportWindowsAndroidAppsToDrive()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white font-extrabold cursor-pointer disabled:opacity-60"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    {exportingAppVault
                      ? 'Exporting App Packages...'
                      : 'Export DRC_Windows_App & DRC_Android_App to Drive'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const url =
                        typeof window !== 'undefined' ? window.location.origin : '';
                      if (url && navigator.clipboard) {
                        navigator.clipboard.writeText(url);
                        setDriveStatus(`Copied App URL (${url}) — paste into PWABuilder.com to export .APK / Windows MSIX installer.`);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 bg-white hover:bg-blue-50 text-blue-800 font-bold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy App URL for PWABuilder
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 2-Second Change Backup Email & Google Drive + Admin PIN Vault */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-emerald-800 to-teal-800 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <RefreshCw className="w-4 h-4 text-amber-300" />
                <span>Google Drive Backup Email &amp; Admin Security PIN Vault</span>
              </div>
              <span className="text-[11px] text-emerald-100">
                App-Only Sandbox (<code className="font-mono-num">drive.file</code>)
              </span>
            </div>
            <div className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="space-y-1">
                <p className="font-bold text-slate-900">
                  Active Backup Email:{' '}
                  <span className="text-blue-800 font-mono-num">
                    {connectedEmail || 'Not Connected'}
                  </span>
                </p>
                <p className="text-slate-600">
                  Switch Google Drive account in 2 seconds with Admin PIN verification. Only DRC sandbox backups are touched.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-700">Admin PIN:</span>
                  <input
                    type="password"
                    value={newAdminPinInput}
                    onChange={(e) => setNewAdminPinInput(e.target.value)}
                    className="w-20 px-2 py-1 rounded border border-slate-300 text-xs font-mono-num bg-white"
                    placeholder="1234"
                  />
                  <button
                    type="button"
                    onClick={handleSaveNewAdminPin}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Save PIN
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDrivePinError(null);
                    setDrivePinInput('');
                    setDriveOtpInput('');
                    setDriveOtpChallenge(issueTwoFactorOtpChallenge('Switch Authorized Drive Gmail ID'));
                    setDrivePinModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white font-extrabold cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Verify 2FA &amp; Link {MASTER_ADMIN_EMAIL}
                </button>
              </div>
            </div>

            {drivePinModalOpen && (
              <form
                onSubmit={(e) => void handleVerifyDrivePinAndSwitch(e)}
                className="mx-4 mb-4 p-3.5 rounded-lg bg-amber-50 border border-amber-300 flex flex-wrap items-end justify-between gap-3 text-xs"
              >
                <div className="space-y-1 flex-1 min-w-[230px]">
                  <div className="font-extrabold text-amber-950 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-800" />
                    <span>Enter Master Admin PIN + 2FA OTP ({MASTER_ADMIN_EMAIL} Lock)</span>
                  </div>
                  <p className="text-[11px] text-amber-900">
                    Active 2FA OTP:{' '}
                    <strong className="font-mono-num px-1.5 py-0.5 rounded bg-amber-900 text-amber-100 tracking-widest">
                      {driveOtpChallenge?.code || '------'}
                    </strong>{' '}
                    · Default Admin PIN: <strong className="font-mono-num">1234</strong>
                  </p>
                  {drivePinError && (
                    <p className="text-[11px] font-bold text-red-700">{drivePinError}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    autoFocus
                    required
                    value={drivePinInput}
                    onChange={(e) => setDrivePinInput(e.target.value)}
                    placeholder="Admin PIN"
                    className="w-28 px-2.5 py-1.5 rounded border border-amber-400 bg-white font-mono-num"
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={driveOtpInput}
                    onChange={(e) => setDriveOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit OTP"
                    className="w-28 px-2.5 py-1.5 rounded border border-amber-400 bg-white font-mono-num tracking-widest"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                  >
                    Verify &amp; Switch Email
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrivePinModalOpen(false);
                      setDrivePinError(null);
                    }}
                    className="px-3 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Embedded Gemini AI System Doctor (Startup, Switch Off, 15-Day & 30-Day Deep Formula Auto-Repair) */}
          {(() => {
            const report = aiDoctorReport || loadSavedAiDoctorReport();
            const last15 = Number(localStorage.getItem(AI_DOCTOR_15DAY_KEY) || 0);
            const last30 = Number(localStorage.getItem(AI_DOCTOR_30DAY_KEY) || 0);
            return (
              <div className="bg-white rounded-xl border border-indigo-200 shadow-sm overflow-hidden">
                <div className="bg-gradient-to-r from-[#1E1B4B] via-[#312E81] to-[#1D4ED8] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <Bot className="w-4 h-4 text-amber-300" />
                    <span>Embedded Gemini AI System Doctor &amp; 15/30-Day Formula Auto-Repair</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-white/15 text-[11px] font-mono-num font-bold">
                      {report ? `Health: ${report.healthScore}/100 · ${report.statusLabel}` : 'Ready to Scan'}
                    </span>
                    <button
                      type="button"
                      disabled={runningAiDoctor || !onRunAiDoctor}
                      onClick={() => void onRunAiDoctor?.()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer disabled:opacity-60"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {runningAiDoctor ? 'Running AI Doctor...' : '🤖 Run AI Deep Formula & Bug Auto-Repair'}
                    </button>
                  </div>
                </div>
                <div className="p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px] text-slate-700">
                      <span>
                        15-Day Cycle:{' '}
                        <strong>{last15 ? new Date(last15).toLocaleDateString('en-IN') : 'Due Now'}</strong>
                      </span>
                      <span>
                        30-Day Deep Cycle:{' '}
                        <strong>{last30 ? new Date(last30).toLocaleDateString('en-IN') : 'Due Now'}</strong>
                      </span>
                      <span>
                        Runtime Errors Logged:{' '}
                        <strong className={runtimeLogCount > 0 ? 'text-red-700' : 'text-emerald-700'}>
                          {runtimeLogCount}
                        </strong>
                      </span>
                    </div>
                    {runtimeLogCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          clearRuntimeErrorLogs();
                          setRuntimeLogCount(0);
                          playVerifiedBeep();
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold cursor-pointer"
                      >
                        Clear Runtime Error Logs
                      </button>
                    )}
                  </div>

                  {report ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-blue-950">English Diagnostic Report</span>
                          <span className="text-[10px] font-mono-num text-blue-800">
                            {new Date(report.ranAt).toLocaleString('en-IN')} · {report.trigger}
                          </span>
                        </div>
                        <p className="text-slate-800 font-medium">{report.summaryEn}</p>
                        <ul className="list-disc pl-4 text-[11px] text-emerald-900 space-y-0.5">
                          {report.fixesAppliedEn.map((fx, i) => (
                            <li key={i}>{fx}</li>
                          ))}
                        </ul>
                        {report.recommendationsEn.length > 0 && (
                          <p className="text-[11px] text-amber-900 font-semibold">
                            Note: {report.recommendationsEn.join(' ')}
                          </p>
                        )}
                      </div>
                      <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-emerald-950">বাংলা সিস্টেম রিপোর্ট</span>
                          <span className="text-[10px] font-mono-num text-emerald-800">
                            {report.usedGemini ? 'Gemini AI Active' : 'Offline Guard'}
                          </span>
                        </div>
                        <p className="text-slate-800 font-medium">{report.summaryBn}</p>
                        <ul className="list-disc pl-4 text-[11px] text-emerald-900 space-y-0.5">
                          {report.fixesAppliedBn.map((fx, i) => (
                            <li key={i}>{fx}</li>
                          ))}
                        </ul>
                        {report.recommendationsBn.length > 0 && (
                          <p className="text-[11px] text-amber-900 font-semibold">
                            পরামর্শ: {report.recommendationsBn.join(' ')}
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-slate-600">
                      Click <strong>Run AI Deep Formula &amp; Bug Auto-Repair</strong> to audit every CN, Lorry Hire, GST Bill &amp; Ledger formula and generate a bilingual diagnostic report.
                    </p>
                  )}

                  {/* Daily 24h Automatic Non-Destructive Error Cleaner Strip */}
                  <div className="p-3 rounded-lg bg-emerald-50/80 border border-emerald-300 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-700" />
                        <span className="font-extrabold text-emerald-950">
                          Daily 24h Automatic Error Cleaner (Non-Destructive Self-Healing)
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-emerald-300 text-[10px] font-mono-num font-bold text-emerald-900">
                          {getLast24HourCleanerTimestamp() || localStorage.getItem(AI_DOCTOR_24H_CLEANER_KEY)
                            ? `Last 24h Run: ${new Date(
                                getLast24HourCleanerTimestamp() ||
                                  Number(localStorage.getItem(AI_DOCTOR_24H_CLEANER_KEY) || Date.now())
                              ).toLocaleString('en-IN')}`
                            : 'Auto-Runs Every 24h'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={running24hCleaner || !onRun24hCleaner}
                        onClick={() => void handleTriggerCleanerNow()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-xs cursor-pointer disabled:opacity-60"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>{running24hCleaner ? 'Cleaning Safely...' : 'Run Cleaner Now'}</span>
                      </button>
                    </div>
                    {effectiveCleanerReport && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-num">
                        <div className="p-2 rounded bg-white border border-emerald-200">
                          Broken Links Fixed: <strong>{effectiveCleanerReport.brokenLedgerLinksFixed}</strong>
                        </div>
                        <div className="p-2 rounded bg-white border border-emerald-200">
                          Orphaned Records Healed: <strong>{effectiveCleanerReport.orphanedRecordsFixed}</strong>
                        </div>
                        <div className="p-2 rounded bg-white border border-emerald-200">
                          Dup Serials Resolved: <strong>{effectiveCleanerReport.duplicateSerialsResolved}</strong>
                        </div>
                        <div className="p-2 rounded bg-white border border-emerald-200">
                          Stale Caches Cleared: <strong>{effectiveCleanerReport.staleCachesCleared}</strong>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Authorized Hardware Lock Manager (Strict Lock on drc.2015kolkata@gmail.com) */}
          <div className="bg-white rounded-xl border border-amber-300 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-amber-700 to-orange-700 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Cpu className="w-4 h-4 text-amber-200" />
                <span>Hardware Device Lock ({MASTER_ADMIN_PROTECTED_EMAIL})</span>
              </div>
              <span className="text-[11px] text-amber-100">
                Staff User IDs bypass hardware lock; unrecognized Master Admin devices require PIN + 2FA OTP
              </span>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800">
                  Authorized Master Workstations ({authorizedDevices.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setHwMsg(null);
                    setHwOtpChallenge(issueTwoFactorOtpChallenge('Authorize Current Workstation'));
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Authorize / Re-Verify This Hardware
                </button>
              </div>

              {hwOtpChallenge && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const res = authorizeCurrentDeviceWithPinAndOtp({
                      pin: hwPinInput,
                      otp: hwOtpInput,
                      operatorLabel: adminUserId || 'Master Admin',
                    });
                    if (!res.authorized) {
                      playAlertBeep();
                      setHwMsg(res.error || 'Hardware authorization failed.');
                      return;
                    }
                    playVerifiedBeep();
                    setAuthorizedDevices(getAuthorizedHardwareDevices());
                    setHwOtpChallenge(null);
                    setHwPinInput('');
                    setHwOtpInput('');
                    setHwMsg('Current hardware device authorized cleanly for Master Admin.');
                  }}
                  className="p-3 rounded-lg bg-amber-50 border border-amber-300 flex flex-wrap items-center gap-2"
                >
                  <span className="font-bold text-amber-950">
                    OTP: <strong className="font-mono-num px-1.5 py-0.5 rounded bg-amber-900 text-amber-100">{hwOtpChallenge.code}</strong>
                  </span>
                  <input
                    type="password"
                    required
                    value={hwPinInput}
                    onChange={(e) => setHwPinInput(e.target.value)}
                    placeholder="Admin PIN"
                    className="w-28 px-2.5 py-1 rounded border border-amber-400 bg-white font-mono-num"
                  />
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={hwOtpInput}
                    onChange={(e) => setHwOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit OTP"
                    className="w-28 px-2.5 py-1 rounded border border-amber-400 bg-white font-mono-num"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                  >
                    Approve Device
                  </button>
                </form>
              )}

              {hwMsg && (
                <p className="text-[11px] font-bold text-blue-900 bg-blue-50 border border-blue-200 rounded px-2.5 py-1.5">
                  {hwMsg}
                </p>
              )}

              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                {authorizedDevices.length === 0 ? (
                  <div className="p-3 text-slate-500">
                    Current workstation will auto-register on primary Master Admin session.
                  </div>
                ) : (
                  authorizedDevices.map((dev) => (
                    <div key={dev.deviceId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-white">
                      <div>
                        <div className="font-bold text-slate-900">
                          {dev.deviceLabel} <span className="text-slate-500 font-normal">({dev.platform})</span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono-num">
                          ID: {dev.deviceId} · Authorized {new Date(dev.authorizedAt).toLocaleString('en-IN')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthorizedDevices(revokeAuthorizedHardwareDevice(dev.deviceId));
                          setHwMsg(`Revoked device ${dev.deviceLabel}.`);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        Revoke
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Master Admin Credentials Management (User Management) */}
          {isMasterAdmin && !activeStaffSession && (
            <form
              onSubmit={handleUpdateMasterAdmin}
              className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden"
            >
              <div className="bg-gradient-to-r from-[#1E3A8A] to-[#0D47A1] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <KeyRound className="w-4 h-4 text-amber-300" />
                  <span>User Management · Master Admin User ID &amp; Password</span>
                </div>
                <span className="text-xs text-blue-100">
                  Active Admin ID: <strong className="font-mono-num text-white">{adminUserId}</strong>
                </span>
              </div>
              <div className="p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs items-end">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Current Admin Password
                  </label>
                  <input
                    type="password"
                    required
                    value={adminCurrentPwd}
                    onChange={(e) => setAdminCurrentPwd(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    New Master Admin User ID
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={adminNewId}
                    onChange={(e) => setAdminNewId(e.target.value)}
                    placeholder="admin"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    New Master Admin Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={adminNewPwd}
                    onChange={(e) => setAdminNewPwd(e.target.value)}
                    placeholder="Min 4 characters"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={adminSaving}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-60 h-[34px]"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{adminSaving ? 'Updating...' : 'Update Admin Credentials'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Autonomous Multi-AI Engine & Universal AI Fallback Adapter (Master Admin Settings Only) */}
          {isMasterAdmin && !activeStaffSession && (
            <div className="bg-white rounded-xl border border-indigo-200 shadow-sm overflow-hidden">
              <div className="bg-gradient-to-r from-[#0F172A] to-[#1E3A8A] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Cpu className="w-4 h-4 text-cyan-300" />
                  <span>Autonomous Multi-AI Engine &amp; Universal AI Fallback Adapter</span>
                </div>
                <span className="text-[11px] text-cyan-100 font-mono-num">
                  Active Gemini: {aiStatus?.activeGeminiModel || 'gemini-4-hydrogen'} (24h ListModels Cache)
                </span>
              </div>
              <div className="p-4 space-y-3 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5 text-slate-700">
                    <div>
                      <strong>Primary Engine:</strong> Auto-selected via Google ListModels API (24h cache) —{' '}
                      <span className="font-mono-num font-bold text-blue-900">
                        {aiStatus?.activeGeminiModel || 'gemini-4-hydrogen'}
                      </span>{' '}
                      <span className="text-[11px] text-slate-500">
                        ({aiStatus?.geminiConfigured ? 'Server Connected' : 'Offline Manual Fallback Ready'})
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Fallback Chain: 1. Gemini (Auto-Latest) → 2. OpenAI (ChatGPT) → 3. Anthropic (Claude) → 4. 100% Offline Manual/Tesseract Mode.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={aiFallbackBusy}
                    onClick={async () => {
                      setAiFallbackBusy(true);
                      setAiFallbackErr(null);
                      setAiFallbackMsg(null);
                      try {
                        const tok = loadSavedErpSession()?.adminToken;
                        const resp = await fetch('/api/ai/refresh-models', {
                          method: 'POST',
                          headers: {
                            'Content-Type': 'application/json',
                            ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
                          },
                          body: JSON.stringify({ adminPassword: aiFallbackPwd || undefined }),
                        });
                        const data = await resp.json();
                        if (!resp.ok) {
                          throw new Error(data.error || 'Failed to refresh ListModels cache');
                        }
                        setAiStatus(data);
                        setAiFallbackMsg(`Refreshed active Gemini model: ${data.activeGeminiModel}`);
                      } catch (err) {
                        setAiFallbackErr(err instanceof Error ? err.message : 'Unable to refresh models');
                      } finally {
                        setAiFallbackBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh Model Cache</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* OpenAI (ChatGPT) Optional Fallback */}
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">OpenAI (ChatGPT) Fallback (Optional)</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          aiStatus?.openaiConfigured
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {aiStatus?.openaiConfigured ? `Configured (${aiStatus.openaiHint})` : 'Not Set'}
                      </span>
                    </div>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={openaiKeyInput}
                      onChange={(e) => setOpenaiKeyInput(e.target.value)}
                      placeholder="Optional OpenAI API Key (sk-...)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                    <input
                      type="text"
                      value={openaiModelInput}
                      onChange={(e) => setOpenaiModelInput(e.target.value)}
                      placeholder="Model (default: gpt-4o-mini)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                  </div>

                  {/* Anthropic (Claude) Optional Fallback */}
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">Anthropic (Claude) Fallback (Optional)</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          aiStatus?.anthropicConfigured
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {aiStatus?.anthropicConfigured ? `Configured (${aiStatus.anthropicHint})` : 'Not Set'}
                      </span>
                    </div>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={anthropicKeyInput}
                      onChange={(e) => setAnthropicKeyInput(e.target.value)}
                      placeholder="Optional Anthropic API Key (sk-ant-...)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                    <input
                      type="text"
                      value={anthropicModelInput}
                      onChange={(e) => setAnthropicModelInput(e.target.value)}
                      placeholder="Model (default: claude-sonnet-4-20250514)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!loadSavedErpSession()?.adminToken && (
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={aiFallbackPwd}
                        onChange={(e) => setAiFallbackPwd(e.target.value)}
                        placeholder="Master Admin Password (to authorize)"
                        className="px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num w-60"
                      />
                    )}
                    <span className="text-[11px] text-slate-500">
                      Keys are stored strictly on server and never exported into backups.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {aiStatus?.openaiConfigured && (
                      <button
                        type="button"
                        disabled={aiFallbackBusy}
                        onClick={async () => {
                          setAiFallbackBusy(true);
                          setAiFallbackErr(null);
                          setAiFallbackMsg(null);
                          try {
                            const tok = loadSavedErpSession()?.adminToken;
                            const resp = await fetch('/api/ai/fallback-config', {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
                              },
                              body: JSON.stringify({
                                adminPassword: aiFallbackPwd || undefined,
                                clearOpenAi: true,
                              }),
                            });
                            const data = await resp.json();
                            if (!resp.ok) throw new Error(data.error || 'Failed to clear OpenAI key');
                            setAiStatus(data);
                            setAiFallbackMsg('Cleared OpenAI fallback key.');
                          } catch (err) {
                            setAiFallbackErr(err instanceof Error ? err.message : 'Failed');
                          } finally {
                            setAiFallbackBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer"
                      >
                        Clear OpenAI
                      </button>
                    )}
                    {aiStatus?.anthropicConfigured && (
                      <button
                        type="button"
                        disabled={aiFallbackBusy}
                        onClick={async () => {
                          setAiFallbackBusy(true);
                          setAiFallbackErr(null);
                          setAiFallbackMsg(null);
                          try {
                            const tok = loadSavedErpSession()?.adminToken;
                            const resp = await fetch('/api/ai/fallback-config', {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
                              },
                              body: JSON.stringify({
                                adminPassword: aiFallbackPwd || undefined,
                                clearAnthropic: true,
                              }),
                            });
                            const data = await resp.json();
                            if (!resp.ok) throw new Error(data.error || 'Failed to clear Anthropic key');
                            setAiStatus(data);
                            setAiFallbackMsg('Cleared Anthropic fallback key.');
                          } catch (err) {
                            setAiFallbackErr(err instanceof Error ? err.message : 'Failed');
                          } finally {
                            setAiFallbackBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer"
                      >
                        Clear Claude
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={aiFallbackBusy}
                      onClick={async () => {
                        setAiFallbackBusy(true);
                        setAiFallbackErr(null);
                        setAiFallbackMsg(null);
                        try {
                          const tok = loadSavedErpSession()?.adminToken;
                          const resp = await fetch('/api/ai/fallback-config', {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
                            },
                            body: JSON.stringify({
                              adminPassword: aiFallbackPwd || undefined,
                              openaiApiKey: openaiKeyInput.trim() || undefined,
                              openaiModel: openaiModelInput.trim() || undefined,
                              anthropicApiKey: anthropicKeyInput.trim() || undefined,
                              anthropicModel: anthropicModelInput.trim() || undefined,
                            }),
                          });
                          const data = await resp.json();
                          if (!resp.ok) throw new Error(data.error || 'Failed to save fallback configuration');
                          setAiStatus(data);
                          setOpenaiKeyInput('');
                          setAnthropicKeyInput('');
                          setAiFallbackPwd('');
                          setAiFallbackMsg('Universal AI Fallback configuration saved cleanly on server.');
                        } catch (err) {
                          setAiFallbackErr(err instanceof Error ? err.message : 'Failed to save fallback keys');
                        } finally {
                          setAiFallbackBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{aiFallbackBusy ? 'Saving...' : 'Save Fallback Adapter'}</span>
                    </button>
                  </div>
                </div>

                {aiFallbackMsg && (
                  <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                    {aiFallbackMsg}
                  </p>
                )}
                {aiFallbackErr && (
                  <p className="text-[11px] font-bold text-red-800 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                    {aiFallbackErr}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Phase 1 Quick Setup: Clean Slate Reset, Total VFP Folder Upload & Legacy Repair (Master Admin Only) */}
          {isMasterAdmin && !activeStaffSession && (
            <div className="bg-white rounded-xl border-2 border-red-200 shadow-sm overflow-hidden">
              <div className="bg-gradient-to-r from-[#7F1D1D] via-[#991B1B] to-[#0F3D7A] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <ShieldAlert className="w-4 h-4 text-amber-300" />
                  <span>Phase 1 Quick Setup · Clean Slate Reset, Total VFP Folder Upload &amp; Legacy Data Repair</span>
                </div>
                <span className="text-[11px] text-amber-200 font-semibold">
                  Password-Protected Master Admin Tools
                </span>
              </div>
              <div className="p-4 space-y-4 text-xs">
                {/* 1) Separate FY 2025-26 & FY 2026-27 KURVFP (.DBF + .FPT) Importers + Scratch Cleaner */}
                <div className="p-3.5 rounded-lg bg-blue-50/70 border border-blue-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 max-w-2xl">
                      <div className="font-extrabold text-blue-950">
                        FY 2025-26 &amp; FY 2026-27 Separate KURVFP (.DBF + .FPT/.DBT) Folder Importers
                      </div>
                      <div className="text-[11px] text-slate-700">
                        Skips all core VFP program &amp; index files (<code className="font-mono-num">.exe, .fxp, .app, .dll, .prg, .cdx, .dbc</code>), extracts strictly <code className="font-mono-num">.dbf/.fpt/.dbt</code> into the chosen Financial Year, maps every column cleanly into separate fields across FTL, PTL, Logistics &amp; Courier, and carries forward FY 2025-26 closing balances to FY 2026-27 opening balances.
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={autoCollecting || autoCollectImporting}
                        onClick={() => kurvfpFy2526Ref.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60 shadow-xs"
                      >
                        <FolderArchive className="w-4 h-4" />
                        {autoCollecting && autoCollectTargetFy === 'FY 2025-26'
                          ? 'Scanning FY 2025-26...'
                          : 'Upload FY 2025-26 Data (KURVFP)'}
                      </button>
                      <button
                        type="button"
                        disabled={autoCollecting || autoCollectImporting}
                        onClick={() => kurvfpFy2627Ref.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60 shadow-xs"
                      >
                        <FolderArchive className="w-4 h-4" />
                        {autoCollecting && autoCollectTargetFy === 'FY 2026-27'
                          ? 'Scanning FY 2026-27...'
                          : 'Upload FY 2026-27 Data (KURVFP)'}
                      </button>
                      <button
                        type="button"
                        disabled={repairingLegacy}
                        onClick={() => void handleRunLegacyRepair()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-extrabold cursor-pointer whitespace-nowrap disabled:opacity-60"
                      >
                        <Wrench className="w-3.5 h-3.5 text-amber-300" />
                        {repairingLegacy ? 'Indexing...' : 'Housekeeping: Index Data Files'}
                      </button>
                      {onOpenAutoVoucher && (
                        <button
                          type="button"
                          onClick={onOpenAutoVoucher}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-extrabold cursor-pointer whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                          Auto Voucher &amp; Bank Reconciler
                        </button>
                      )}
                    </div>
                  </div>

                  {(idbScratchFiles.length > 0 || (autoCollectResult?.unusedScratchFiles?.length || 0) > 0) && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] text-amber-950">
                        <span className="font-extrabold">
                          Unused Scratch / Temp Files (
                          {(autoCollectResult?.unusedScratchFiles?.length || 0) + idbScratchFiles.length}):
                        </span>{' '}
                        <span className="font-mono-num">
                          {[
                            ...(autoCollectResult?.unusedScratchFiles || []).map((s) => s.name),
                            ...idbScratchFiles.map((s) => s.name),
                          ]
                            .slice(0, 8)
                            .join(', ')}
                          {(autoCollectResult?.unusedScratchFiles?.length || 0) + idbScratchFiles.length > 8
                            ? '…'
                            : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={cleaningScratch}
                        onClick={() => void handleDeleteAllUnusedScratchFiles()}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded bg-red-700 hover:bg-red-800 text-white font-extrabold text-[11px] cursor-pointer disabled:opacity-60"
                      >
                        <Trash2 className="w-3 h-3" />
                        {cleaningScratch ? 'Deleting...' : 'Delete All Unused Scratch Files'}
                      </button>
                    </div>
                  )}
                </div>

                {autoCollectResult && (
                  <div className="p-3 rounded-lg bg-blue-50 border border-blue-300 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-blue-950">
                          KURVFP Preview ({autoCollectResult.processedFiles.length} data table(s) · Target FY:{' '}
                          <span className="font-mono-num text-emerald-800">
                            {autoCollectResult.forcedTargetFy ||
                              autoCollectTargetFy ||
                              autoCollectResult.detectedFys.join(', ') ||
                              activeFy}
                          </span>
                          )
                        </span>
                        {autoCollectResult.skippedProgramFiles.length > 0 && (
                          <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold text-[10px]">
                            Skipped Program/Index: {autoCollectResult.skippedProgramFiles.length}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={autoCollectImporting}
                          onClick={handleConfirmAutoCollectImport}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold cursor-pointer disabled:opacity-60"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {autoCollectImporting
                            ? 'Importing...'
                            : `Confirm & Import ${autoCollectResult.forcedTargetFy || autoCollectTargetFy || 'All Old'} Data`}
                        </button>
                        <button
                          type="button"
                          disabled={autoCollectImporting}
                          onClick={() => {
                            setAutoCollectResult(null);
                            setAutoCollectTargetFy(null);
                          }}
                          className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-700 font-mono-num">
                      Parties: {autoCollectResult.parties.filter((p) => p.partyType === 'Customer').length} · Owners:{' '}
                      {autoCollectResult.parties.filter((p) => p.partyType === 'TruckOwner').length} · Brokers:{' '}
                      {autoCollectResult.brokersAddedCount} · Vehicles: {autoCollectResult.vehicles.length} · Drivers:{' '}
                      {autoCollectResult.drivers.length} · Stations: {autoCollectResult.destinations.length} · Materials:{' '}
                      {autoCollectResult.materials.length} · CN: {autoCollectResult.consignments.length} · Challans:{' '}
                      {autoCollectResult.lorryHires.length} · Bills: {autoCollectResult.invoices.length} · PTL/Log/Courier:{' '}
                      {autoCollectResult.logisticsParties.length +
                        autoCollectResult.logisticsDockets.length +
                        autoCollectResult.logisticsInvoices.length}
                    </div>
                  </div>
                )}

                {/* 2) Master Kill-Switch & Deep Storage Wipe + Selective Delete Checklist */}
                <div
                  className={`p-3.5 rounded-lg border-2 flex flex-wrap items-center justify-between gap-3 ${
                    compState.masterSystemEnabled !== false
                      ? 'bg-emerald-50/80 border-emerald-300'
                      : 'bg-red-100 border-red-400'
                  }`}
                >
                  <div className="space-y-0.5 max-w-2xl">
                    <div className="font-extrabold text-sm flex items-center gap-2 text-slate-900">
                      <Power
                        className={`w-4 h-4 ${
                          compState.masterSystemEnabled !== false ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      />
                      <span>
                        Master System Switch (ON / OFF):{' '}
                        <span
                          className={
                            compState.masterSystemEnabled !== false ? 'text-emerald-800' : 'text-red-800'
                          }
                        >
                          {compState.masterSystemEnabled !== false ? 'SYSTEM ONLINE (ON)' : 'HALTED & LOCKED (OFF)'}
                        </span>
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-700">
                      Switching OFF immediately halts all background syncs, watchdogs, AI scans, scheduled Drive timers, Voice AI, and locks non-Admin staff screens. Admin retains access here to turn it back ON.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={masterKillSwitchBusy}
                    onClick={() => void handleToggleMasterSystemSwitch(compState.masterSystemEnabled === false)}
                    className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-extrabold cursor-pointer shadow-sm disabled:opacity-60 ${
                      compState.masterSystemEnabled !== false
                        ? 'bg-red-700 hover:bg-red-800 text-white'
                        : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                    }`}
                  >
                    <Power className="w-4 h-4" />
                    <span>
                      {masterKillSwitchBusy
                        ? 'Applying...'
                        : compState.masterSystemEnabled !== false
                        ? 'Turn Master System OFF'
                        : 'Turn Master System ON'}
                    </span>
                  </button>
                </div>

                <form
                  onSubmit={handleExecuteCleanSlateReset}
                  className="p-3.5 rounded-lg bg-red-50/70 border border-red-200 space-y-3"
                >
                  <div>
                    <div className="font-extrabold text-red-950 flex items-center gap-1.5">
                      <Trash2 className="w-4 h-4 text-red-600" />
                      <span>Data Management · Deep Storage Wipe &amp; Selective Delete Checklist</span>
                    </div>
                    <p className="text-[11px] text-red-900 mt-0.5">
                      Wipes selected or ALL old/sample/corrupt records across IndexedDB, LocalStorage, CacheStorage, sync queues, and Firestore mirror—keeping Master Admin credentials, Staff accounts, and Company settings intact.
                    </p>
                  </div>

                  {/* Selective Delete Checklist */}
                  <div className="p-2.5 rounded-lg bg-white/90 border border-red-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold text-red-950">
                        Selective Delete Checklist ({selectiveCols.length}/{WIPEABLE_ERP_COLLECTIONS.length} tables checked)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectiveCols([...WIPEABLE_ERP_COLLECTIONS]);
                            setWipeIdbRawOpt(true);
                            setWipeLocalCacheOpt(true);
                            setWipeCacheStorageOpt(true);
                          }}
                          className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[10px] font-bold cursor-pointer"
                        >
                          Select All
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectiveCols([]);
                            setWipeIdbRawOpt(false);
                            setWipeLocalCacheOpt(false);
                            setWipeCacheStorageOpt(false);
                          }}
                          className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 text-[10px] font-bold cursor-pointer"
                        >
                          Clear All Checks
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-1.5 text-[10px] font-semibold text-slate-800">
                      {WIPEABLE_ERP_COLLECTIONS.map((col) => {
                        const checked = selectiveCols.includes(col);
                        return (
                          <label
                            key={col}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border cursor-pointer ${
                              checked ? 'bg-red-50 border-red-300 text-red-950' : 'bg-white border-slate-200'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectiveCols((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, col]))
                                    : prev.filter((c) => c !== col)
                                )
                              }
                            />
                            <span className="truncate font-mono-num">{col}</span>
                          </label>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1 text-[10px] font-bold text-slate-800">
                      <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-50 border border-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wipeIdbRawOpt}
                          onChange={(e) => setWipeIdbRawOpt(e.target.checked)}
                        />
                        <span>IndexedDB Raw DBF Archive &amp; Queues</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-50 border border-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wipeLocalCacheOpt}
                          onChange={(e) => setWipeLocalCacheOpt(e.target.checked)}
                        />
                        <span>LocalStorage Drafts &amp; Caches</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-50 border border-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wipeCacheStorageOpt}
                          onChange={(e) => setWipeCacheStorageOpt(e.target.checked)}
                        />
                        <span>Browser CacheStorage</span>
                      </label>
                    </div>
                  </div>

                  <label className="inline-flex items-center gap-2 text-[11px] font-bold text-red-950 bg-white/80 border border-red-200 rounded px-2.5 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cleanDriveAlso}
                      onChange={(e) => setCleanDriveAlso(e.target.checked)}
                      className="rounded border-red-400 text-red-700"
                    />
                    <span>
                      Also clean redundant &amp; old backup files inside Google Drive (
                      {driveAccessToken && isDriveEmailAuthorized
                        ? `Connected: ${connectedEmail}`
                        : 'connect Master Gmail if needed'}
                      )
                    </span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                    <div>
                      <label className="block text-[11px] font-bold text-red-950 mb-1">
                        Master Admin Password
                      </label>
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        value={cleanSlatePwd}
                        onChange={(e) => setCleanSlatePwd(e.target.value)}
                        placeholder="Enter Master Admin password"
                        className="w-full px-2.5 py-1.5 rounded border border-red-300 bg-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-red-950 mb-1">
                        Type CLEAR ALL to confirm
                      </label>
                      <input
                        type="text"
                        required
                        value={cleanSlateConfirmText}
                        onChange={(e) => setCleanSlateConfirmText(e.target.value)}
                        placeholder="CLEAR ALL"
                        className="w-full px-2.5 py-1.5 rounded border border-red-300 bg-white font-mono-num uppercase"
                      />
                    </div>
                    <div>
                      <button
                        type="button"
                        disabled={cleanSlateBusy}
                        onClick={() => void executeWipeFlow('selective')}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-extrabold cursor-pointer disabled:opacity-60 h-[34px]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{cleanSlateBusy ? 'Wiping...' : 'Delete Selected Only'}</span>
                      </button>
                    </div>
                    <div>
                      <button
                        type="submit"
                        disabled={cleanSlateBusy}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-red-700 hover:bg-red-800 text-white font-extrabold cursor-pointer disabled:opacity-60 h-[34px]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{cleanSlateBusy ? 'Wiping...' : 'Deep Storage Wipe'}</span>
                      </button>
                    </div>
                  </div>
                  {cleanSlateMsg && (
                    <p className="text-[11px] font-bold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                      {cleanSlateMsg}
                    </p>
                  )}
                  {cleanSlateErr && (
                    <p className="text-[11px] font-bold text-red-900 bg-red-100 border border-red-300 rounded px-2.5 py-1.5">
                      {cleanSlateErr}
                    </p>
                  )}
                </form>

                {/* 3) Live Self-Updating Project Report Book (English + বাংলা) & 24h Auto Error Cleaner */}
                <div className="p-4 rounded-xl bg-gradient-to-br from-indigo-50 via-blue-50 to-emerald-50 border-2 border-indigo-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-extrabold text-sm text-indigo-950 flex items-center gap-2">
                        <BookOpen className="w-4 h-4 text-indigo-700" />
                        <span>
                          Live Self-Updating &apos;Project Report&apos; Book (English + বাংলা) &amp; 24h Error Cleaner
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-700">
                        Auto-regenerates &amp; overwrites{' '}
                        <span className="font-mono-num font-bold text-indigo-900">
                          {PROJECT_REPORT_DRIVE_FOLDER}/{PROJECT_REPORT_DRIVE_FILENAME}
                        </span>{' '}
                        on Google Drive on new builds, includes complete architecture diagrams &amp; AI Recreation Blueprint.
                      </p>
                    </div>
                    <span className="px-2 py-1 rounded bg-white border border-indigo-200 text-[10px] font-mono-num font-bold text-indigo-900">
                      Build: {APP_REPORT_BUILD_SIGNATURE.slice(0, 28)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={projectReportBusy}
                      onClick={() => void handleSyncDownloadProjectReport()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 shadow-xs"
                    >
                      <CloudUpload className="w-4 h-4" />
                      <span>
                        {projectReportBusy ? 'Building Report...' : 'Sync / Download Project Report'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyAiBlueprint()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer shadow-xs"
                    >
                      <Copy className="w-4 h-4 text-amber-300" />
                      <span>{blueprintCopied ? 'Copied AI Blueprint!' : 'Copy AI Blueprint'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={projectReportBusy}
                      onClick={() => void handleShareProjectReport('whatsapp')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>Share WhatsApp</span>
                    </button>

                    <button
                      type="button"
                      disabled={projectReportBusy}
                      onClick={() => void handleShareProjectReport('email')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Share Email</span>
                    </button>

                    <button
                      type="button"
                      disabled={projectReportBusy}
                      onClick={() => void handleShareProjectReport('system')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 text-xs font-extrabold cursor-pointer disabled:opacity-60"
                    >
                      <Share2 className="w-3.5 h-3.5 text-indigo-700" />
                      <span>System Share</span>
                    </button>

                    <button
                      type="button"
                      disabled={running24hCleaner || !onRun24hCleaner}
                      onClick={() => void handleTriggerCleanerNow()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold cursor-pointer disabled:opacity-60"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>{running24hCleaner ? 'Running Cleaner...' : 'Run Cleaner Now'}</span>
                    </button>
                  </div>

                  {effectiveCleanerReport && (
                    <div className="p-2.5 rounded-lg bg-white/90 border border-emerald-200 space-y-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-emerald-950">
                          {effectiveCleanerReport.summaryEn}
                        </span>
                        <span className="font-mono-num text-[10px] text-slate-600">
                          Last 24h Run: {new Date(effectiveCleanerReport.ranAt).toLocaleString('en-IN')}
                        </span>
                      </div>
                      <p className="text-emerald-900 font-semibold">{effectiveCleanerReport.summaryBn}</p>
                    </div>
                  )}

                  {projectReportStatus && (
                    <p className="text-[11px] font-bold text-emerald-900 bg-emerald-100/80 border border-emerald-300 rounded px-2.5 py-1.5">
                      {projectReportStatus}
                    </p>
                  )}
                  {projectReportErr && (
                    <p className="text-[11px] font-bold text-red-900 bg-red-100 border border-red-300 rounded px-2.5 py-1.5">
                      {projectReportErr}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Staff Operator Session Switcher (50+ Branch Staff Logins) */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <ShieldCheck className="w-4 h-4" />
                <span>
                  User Management · 1 Master Admin + 50+ Branch Staff Logins ({staffAccounts.length} Staff IDs)
                </span>
              </div>
              <div className="text-xs text-blue-100">
                Current Session:{' '}
                <span className="font-bold text-white">
                  {activeStaffSession
                    ? `${activeStaffSession.displayName} (${activeStaffSession.staffCode} · ${
                        activeStaffSession.branchCode || 'ALL'
                      })`
                    : isMasterAdmin
                    ? `Master Admin (${adminUserId} · All Branches)`
                    : 'Operator'}
                </span>
              </div>
            </div>

            <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
              {/* Switch Operator Login */}
              <form
                onSubmit={handleStaffOperatorLogin}
                className="lg:col-span-4 p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5"
              >
                <p className="font-bold text-slate-900">Quick Staff User ID Switcher</p>
                <input
                  type="text"
                  required
                  value={loginCode}
                  onChange={(e) => setLoginCode(e.target.value)}
                  placeholder="Staff User ID (e.g. DRC-STAFF-01)"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                />
                <input
                  type="password"
                  required
                  value={loginPin}
                  onChange={(e) => setLoginPin(e.target.value)}
                  placeholder="Password"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                  >
                    Switch to Staff ID
                  </button>
                  {activeStaffSession && isMasterAdmin && (
                    <button
                      type="button"
                      onClick={() => onSwitchStaffSession(null)}
                      className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 font-semibold cursor-pointer"
                    >
                      Restore Master Admin
                    </button>
                  )}
                </div>
                {loginMsg && <p className="text-[11px] font-semibold text-blue-800">{loginMsg}</p>}
              </form>

              {/* Create Unlimited Branch Staff User IDs & Passwords */}
              <form
                onSubmit={handleCreateStaff}
                className="lg:col-span-8 p-3.5 rounded-lg border border-slate-200 space-y-3"
              >
                <p className="font-bold text-slate-900 flex items-center gap-1.5">
                  <UserPlus className="w-4 h-4 text-blue-700" />
                  <span>Create New Staff User ID &amp; Password (50+ Windows / Android Logins)</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      Staff User ID
                    </label>
                    <input
                      type="text"
                      required
                      value={staffCode}
                      onChange={(e) => setStaffCode(e.target.value)}
                      placeholder="DRC-STF-03"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      Staff Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={staffName}
                      onChange={(e) => setStaffName(e.target.value)}
                      placeholder="Staff Full Name"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      Assigned Branch
                    </label>
                    <SearchableSelect
                      ariaLabel="Assigned Branch"
                      value={staffBranch}
                      onChange={setStaffBranch}
                      options={BRANCH_OPTIONS.map((b) => ({
                        value: b,
                        label: `Branch: ${b}`,
                      }))}
                      triggerClassName="!py-1.5 !font-semibold"
                      searchPlaceholder="Search branch..."
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      Role
                    </label>
                    <SearchableSelect
                      ariaLabel="Staff Role"
                      value={staffRole}
                      onChange={(val) => setStaffRole(val as StaffRole)}
                      options={['Accounts', 'Billing', 'Dispatch', 'Manager', 'Viewer']}
                      triggerClassName="!py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      Login Password
                    </label>
                    <input
                      type="text"
                      required
                      minLength={4}
                      value={staffPin}
                      onChange={(e) => setStaffPin(e.target.value)}
                      placeholder="Password (4+ chars)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={staffBankName}
                    onChange={(e) => setStaffBankName(e.target.value)}
                    placeholder="Staff Bank Name (Optional)"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                  />
                  <input
                    type="text"
                    value={staffBankAcc}
                    onChange={(e) => setStaffBankAcc(e.target.value)}
                    placeholder="Staff Bank A/C No (Auto-Fetch)"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                  <input
                    type="text"
                    value={staffBankIfsc}
                    onChange={(e) => setStaffBankIfsc(e.target.value.toUpperCase())}
                    placeholder="IFSC Code"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
                  />
                  <input
                    type="text"
                    value={staffUpi}
                    onChange={(e) => setStaffUpi(e.target.value)}
                    placeholder="Staff UPI ID (e.g. name@upi)"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                </div>
                <div className="flex flex-wrap gap-3">
                  {ALL_PERMISSIONS.map((perm) => (
                    <label key={perm.key} className="inline-flex items-center gap-1 font-medium">
                      <input
                        type="checkbox"
                        checked={staffPerms.includes(perm.key)}
                        onChange={(e) => {
                          setStaffPerms((prev) =>
                            e.target.checked
                              ? [...prev, perm.key]
                              : prev.filter((k) => k !== perm.key)
                          );
                        }}
                      />
                      {perm.label}
                    </label>
                  ))}
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    Create Staff User ID &amp; Password
                  </button>
                </div>
              </form>
            </div>

            <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700">
                Registered Staff IDs ({filteredStaff.length})
              </span>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={staffSearch}
                  onChange={(e) => setStaffSearch(e.target.value)}
                  placeholder="Search Staff ID, name, branch..."
                  className="pl-8 pr-3 py-1 rounded border border-slate-300 bg-white text-xs w-56 focus:outline-none"
                />
              </div>
            </div>

            <PaginatedDataTable
              data={filteredStaff}
              columns={staffColumns}
              getRowId={(s) => s.id}
              defaultPageSize={50}
              emptyMessage="No staff accounts created yet."
            />
          </div>

          {/* Company & Bank Details Settings */}
          <form
            onSubmit={handleSaveCompanySettings}
            className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden"
          >
            <div className="bg-slate-800 text-white px-4 py-2.5 text-sm font-bold">
              Company Profile, Tax &amp; PNB Bank Configuration
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Company Name</label>
                <input
                  type="text"
                  value={compState.companyName}
                  onChange={(e) => setCompState({ ...compState, companyName: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">PAN Number</label>
                <input
                  type="text"
                  value={compState.pan}
                  onChange={(e) => setCompState({ ...compState, pan: e.target.value.toUpperCase() })}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
              </div>
              <div>
                <GstinInputField
                  label="Company GSTIN (15-Char Checksum)"
                  value={compState.gstin}
                  onChange={(val) => setCompState({ ...compState, gstin: val })}
                  compact
                  placeholder="19DGTPS3540M1ZZ"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Office Address</label>
                <input
                  type="text"
                  value={compState.address}
                  onChange={(e) => setCompState({ ...compState, address: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Active Default FY</label>
                <SearchableSelect
                  ariaLabel="Active Default FY"
                  value={compState.currentFy}
                  onChange={(val) => setCompState({ ...compState, currentFy: val })}
                  options={fyChoices}
                  triggerClassName="!py-1.5 !font-mono-num"
                  searchPlaceholder="Search FY..."
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Bank Name</label>
                <input
                  type="text"
                  value={compState.bankName}
                  onChange={(e) => setCompState({ ...compState, bankName: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Account No</label>
                <input
                  type="text"
                  value={compState.accountNo}
                  onChange={(e) => setCompState({ ...compState, accountNo: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">IFSC &amp; SWIFT</label>
                <input
                  type="text"
                  value={`${compState.ifsc} / ${compState.swift}`}
                  onChange={(e) => {
                    const [ifsc, swift] = e.target.value.split('/').map((x) => x.trim());
                    setCompState({ ...compState, ifsc: ifsc || '', swift: swift || '' });
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                />
              </div>

              {/* Security & Idle Auto-Lock Timer + Future FY */}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Auto-Lock Screen Timer (Idle Timeout)
                </label>
                <SearchableSelect
                  ariaLabel="Auto-Lock Screen Timer"
                  value={String(compState.autoLockMinutes ?? 5)}
                  onChange={(val) =>
                    setCompState({ ...compState, autoLockMinutes: Number(val) })
                  }
                  options={[
                    { value: '1', label: '1 Minute' },
                    { value: '2', label: '2 Minutes' },
                    { value: '5', label: '5 Minutes (Recommended Default)' },
                    { value: '10', label: '10 Minutes' },
                    { value: '15', label: '15 Minutes' },
                    { value: '0', label: 'Off (Disable Auto-Lock)' },
                  ]}
                  triggerClassName="!py-1.5 !font-semibold"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Add Future Financial Year</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newFyInput}
                    onChange={(e) => setNewFyInput(e.target.value)}
                    placeholder="FY 2027-28"
                    className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                  />
                  <button
                    type="button"
                    onClick={handleAddFutureFy}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add FY
                  </button>
                </div>
              </div>
              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-700 py-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compState.lockSourceInspection !== false}
                    onChange={(e) =>
                      setCompState({ ...compState, lockSourceInspection: e.target.checked })
                    }
                  />
                  Protect Production Screen (Block Inspect / Right-Click outside inputs)
                </label>
              </div>

              {/* Multi-Bank Accounts (Unlimited 6+), Branch Offices, UPI QR & WhatsApp Cloud API */}
              <div className="md:col-span-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 flex items-center gap-1.5">
                    <Landmark className="w-4 h-4 text-blue-700" />
                    <span>Company Bank Accounts &amp; UPI QR Codes ({(compState.bankAccounts || []).length} configured — Unlimited)</span>
                  </p>
                  <button
                    type="button"
                    onClick={handleAddBankAccount}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Bank Account
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Primary Default UPI ID (for Tax Invoice BANK QR)</label>
                    <input
                      type="text"
                      value={compState.upiId || ''}
                      onChange={(e) => setCompState({ ...compState, upiId: e.target.value })}
                      placeholder="dolphinroadcarriers@pnb"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">WhatsApp Cloud Phone ID (Optional)</label>
                      <input
                        type="text"
                        value={compState.whatsappCloud?.phoneNumberId || ''}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            whatsappCloud: {
                              ...(compState.whatsappCloud || { accessToken: '' }),
                              phoneNumberId: e.target.value,
                            },
                          })
                        }
                        placeholder="Optional Meta Phone ID"
                        className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">WhatsApp Cloud Token</label>
                      <input
                        type="password"
                        value={compState.whatsappCloud?.accessToken || ''}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            whatsappCloud: {
                              ...(compState.whatsappCloud || { phoneNumberId: '' }),
                              accessToken: e.target.value,
                            },
                          })
                        }
                        placeholder="Bearer Token"
                        className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                      />
                    </div>
                  </div>
                </div>

                {/* Optional Future Bank Connected API Key Box */}
                <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-blue-950">
                      Bank Connected API Key (Optional Auto-Feed Integration)
                    </span>
                    <label className="inline-flex items-center gap-1.5 font-semibold text-blue-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(compState.bankApiConfig?.enabled)}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            bankApiConfig: {
                              ...(compState.bankApiConfig || {}),
                              enabled: e.target.checked,
                            },
                          })
                        }
                      />
                      Enable Bank API Webhook
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <input
                      type="text"
                      value={compState.bankApiConfig?.providerName || ''}
                      onChange={(e) =>
                        setCompState({
                          ...compState,
                          bankApiConfig: {
                            ...(compState.bankApiConfig || {}),
                            providerName: e.target.value,
                          },
                        })
                      }
                      placeholder="Provider (PNB Corporate / Setu AA / HDFC)"
                      className="px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                    />
                    <input
                      type="text"
                      value={compState.bankApiConfig?.clientId || ''}
                      onChange={(e) =>
                        setCompState({
                          ...compState,
                          bankApiConfig: {
                            ...(compState.bankApiConfig || {}),
                            clientId: e.target.value,
                          },
                        })
                      }
                      placeholder="Client ID / Merchant ID"
                      className="px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                    />
                    <input
                      type="password"
                      value={compState.bankApiConfig?.apiKey || ''}
                      onChange={(e) =>
                        setCompState({
                          ...compState,
                          bankApiConfig: {
                            ...(compState.bankApiConfig || {}),
                            apiKey: e.target.value,
                          },
                        })
                      }
                      placeholder="Bank Connected API Key"
                      className="px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                    />
                    <input
                      type="password"
                      value={compState.bankApiConfig?.webhookSecret || ''}
                      onChange={(e) =>
                        setCompState({
                          ...compState,
                          bankApiConfig: {
                            ...(compState.bankApiConfig || {}),
                            webhookSecret: e.target.value,
                          },
                        })
                      }
                      placeholder="Webhook Signing Secret"
                      className="px-2.5 py-1.5 rounded border border-slate-300 font-mono-num bg-white"
                    />
                  </div>
                </div>
                {(compState.bankAccounts || []).map((bank, idx) => (
                  <div key={bank.id} className="p-2.5 rounded-lg bg-white border border-slate-200 grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                    <input
                      type="text"
                      value={bank.accountName}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          bankAccounts: (prev.bankAccounts || []).map((b, i) =>
                            i === idx ? { ...b, accountName: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="Account Name (e.g. PNB Main)"
                      className="px-2 py-1 rounded border border-slate-300 font-semibold"
                    />
                    <input
                      type="text"
                      value={bank.bankName}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          bankAccounts: (prev.bankAccounts || []).map((b, i) =>
                            i === idx ? { ...b, bankName: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="Bank Name"
                      className="px-2 py-1 rounded border border-slate-300"
                    />
                    <input
                      type="text"
                      value={bank.accountNo}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          bankAccounts: (prev.bankAccounts || []).map((b, i) =>
                            i === idx ? { ...b, accountNo: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="A/C Number"
                      className="px-2 py-1 rounded border border-slate-300 font-mono-num"
                    />
                    <input
                      type="text"
                      value={bank.ifsc}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          bankAccounts: (prev.bankAccounts || []).map((b, i) =>
                            i === idx ? { ...b, ifsc: e.target.value.toUpperCase() } : b
                          ),
                        }))
                      }
                      placeholder="IFSC Code"
                      className="px-2 py-1 rounded border border-slate-300 font-mono-num"
                    />
                    <input
                      type="text"
                      value={bank.upiId || ''}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          bankAccounts: (prev.bankAccounts || []).map((b, i) =>
                            i === idx ? { ...b, upiId: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="UPI ID for QR"
                      className="px-2 py-1 rounded border border-slate-300 font-mono-num"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCompState((prev) => ({
                            ...prev,
                            bankAccounts: (prev.bankAccounts || []).map((b, i) => ({
                              ...b,
                              isDefault: i === idx,
                            })),
                          }))
                        }
                        className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
                          bank.isDefault
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {bank.isDefault ? 'Default' : 'Set Default'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCompState((prev) => ({
                            ...prev,
                            bankAccounts: (prev.bankAccounts || []).filter((_, i) => i !== idx),
                          }))
                        }
                        className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        title="Remove bank"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-indigo-700" />
                    <span>Branch Office Parameters ({(compState.branches || []).length} configured)</span>
                  </p>
                  <button
                    type="button"
                    onClick={handleAddBranchOffice}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Branch Office
                  </button>
                </div>
                {(compState.branches || []).map((br, idx) => (
                  <div key={br.id} className="p-2 rounded bg-white border border-slate-200 grid grid-cols-1 sm:grid-cols-5 gap-2 items-center">
                    <input
                      type="text"
                      value={br.branchCode}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          branches: (prev.branches || []).map((x, i) =>
                            i === idx ? { ...x, branchCode: e.target.value.toUpperCase() } : x
                          ),
                        }))
                      }
                      placeholder="Code (KOL-HQ)"
                      className="px-2 py-1 rounded border border-slate-300 font-mono-num font-bold"
                    />
                    <input
                      type="text"
                      value={br.branchName}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          branches: (prev.branches || []).map((x, i) =>
                            i === idx ? { ...x, branchName: e.target.value } : x
                          ),
                        }))
                      }
                      placeholder="Branch Office Name"
                      className="px-2 py-1 rounded border border-slate-300"
                    />
                    <GstinInputField
                      label="Branch GSTIN"
                      value={br.gstin || ''}
                      onChange={(val) =>
                        setCompState((prev) => ({
                          ...prev,
                          branches: (prev.branches || []).map((x, i) =>
                            i === idx ? { ...x, gstin: val } : x
                          ),
                        }))
                      }
                      compact
                      placeholder="Branch GSTIN (Optional)"
                    />
                    <input
                      type="text"
                      value={br.address}
                      onChange={(e) =>
                        setCompState((prev) => ({
                          ...prev,
                          branches: (prev.branches || []).map((x, i) =>
                            i === idx ? { ...x, address: e.target.value } : x
                          ),
                        }))
                      }
                      placeholder="Branch Address"
                      className="px-2 py-1 rounded border border-slate-300"
                    />
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={br.phone}
                        onChange={(e) =>
                          setCompState((prev) => ({
                            ...prev,
                            branches: (prev.branches || []).map((x, i) =>
                              i === idx ? { ...x, phone: e.target.value } : x
                            ),
                          }))
                        }
                        placeholder="Phone"
                        className="flex-1 min-w-0 px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setCompState((prev) => ({
                            ...prev,
                            branches: (prev.branches || []).filter((_, i) => i !== idx),
                          }))
                        }
                        className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        title="Remove branch"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Unlimited Editable Company Parameters Hub */}
              <div className="md:col-span-3 p-3.5 rounded-lg bg-indigo-50/60 border border-indigo-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-indigo-950 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-indigo-700" />
                    <span>Unlimited Editable Company Parameters Hub (Drive Folder, Serial Lock, Voice, Tax Slabs &amp; Terms)</span>
                  </p>
                  <span className="text-[11px] font-semibold text-indigo-800">
                    100% Configurable · Zero Hardcoded Locks
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Google Drive Vault Root Folder</label>
                    <input
                      type="text"
                      value={compState.driveRootFolder || 'Dolphin_Road_Carriers_ERP'}
                      onChange={(e) => setCompState({ ...compState, driveRootFolder: e.target.value })}
                      placeholder="Dolphin_Road_Carriers_ERP"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Default Voice Co-Pilot Language</label>
                    <SearchableSelect
                      ariaLabel="Default Voice Co-Pilot Language"
                      value={compState.defaultVoiceLang || 'en'}
                      onChange={(val) =>
                        setCompState({
                          ...compState,
                          defaultVoiceLang: (val as 'bn' | 'en' | 'off') || 'en',
                        })
                      }
                      options={[
                        { value: 'en', label: 'English (en-IN) — Calm Official' },
                        { value: 'bn', label: 'বাংলা (bn-IN) — Bengali Co-Pilot' },
                        { value: 'off', label: 'OFF (Silent)' },
                      ]}
                      triggerClassName="!py-1.5 !bg-white !font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Editable GST Tax Slabs (% comma-separated)</label>
                    <input
                      type="text"
                      value={(compState.taxSlabs && compState.taxSlabs.length > 0 ? compState.taxSlabs : [0, 5, 12, 18]).join(', ')}
                      onChange={(e) => {
                        const parsed = e.target.value
                          .split(',')
                          .map((s) => Number(s.trim()))
                          .filter((n) => Number.isFinite(n) && n >= 0 && n <= 40);
                        setCompState({
                          ...compState,
                          taxSlabs: parsed.length > 0 ? parsed : [0, 5, 12, 18],
                        });
                      }}
                      placeholder="0, 5, 12, 18"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white font-mono-num"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer bg-white p-2 rounded border border-slate-200">
                    <input
                      type="checkbox"
                      checked={compState.lastSavedNoLock !== false}
                      onChange={(e) => setCompState({ ...compState, lastSavedNoLock: e.target.checked })}
                    />
                    <span>Sequential Serial Lock (Last Saved + 1)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer bg-white p-2 rounded border border-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(compState.autoLockMasterBlocks)}
                      onChange={(e) => setCompState({ ...compState, autoLockMasterBlocks: e.target.checked })}
                    />
                    <span>Auto-Lock Master Blocks by Default</span>
                  </label>
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer bg-white p-2 rounded border border-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(compState.backgroundAiEnabled)}
                      onChange={(e) => setCompState({ ...compState, backgroundAiEnabled: e.target.checked })}
                    />
                    <span>Enable Background Online AI Calls (Default OFF = 0 Quota)</span>
                  </label>
                </div>

                <div className="p-2.5 rounded-lg bg-white border border-indigo-200 space-y-2">
                  <p className="font-bold text-slate-800">Division Serial Prefix &amp; Starting Number Configuration</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">FTL CN Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.ftlCnPrefix || 'KOL'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlCnPrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">FTL CN Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.ftlCnStart ?? 147}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlCnStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">FTL Bill Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.ftlBillPrefix || 'KOL'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlBillPrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">FTL Bill Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.ftlBillStart ?? 101}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlBillStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Quote Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.ftlQuotePrefix || 'DRC/Q'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlQuotePrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Quote Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.ftlQuoteStart ?? 101}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ftlQuoteStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Logistics Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.logisticsPrefix || 'LOG'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), logisticsPrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Logistics Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.logisticsStart ?? 1}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), logisticsStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">PTL Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.ptlPrefix || 'PTL'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ptlPrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">PTL Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.ptlStart ?? 1}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), ptlStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Courier Prefix</label>
                      <input
                        type="text"
                        value={compState.serialConfig?.courierPrefix || 'COUR'}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), courierPrefix: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600">Courier Start</label>
                      <input
                        type="number"
                        value={compState.serialConfig?.courierStart ?? 1}
                        onChange={(e) =>
                          setCompState({
                            ...compState,
                            serialConfig: { ...(compState.serialConfig || {}), courierStart: Number(e.target.value) || 1 },
                          })
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Custom Rate Quotation Terms (Optional)</label>
                    <textarea
                      rows={2}
                      value={compState.quotationCustomTerms || ''}
                      onChange={(e) => setCompState({ ...compState, quotationCustomTerms: e.target.value })}
                      placeholder="Custom quotation terms & payment guarantee lines..."
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Custom Sec 194C Declaration Note (Optional)</label>
                    <textarea
                      rows={2}
                      value={compState.declarationCustomTerms || ''}
                      onChange={(e) => setCompState({ ...compState, declarationCustomTerms: e.target.value })}
                      placeholder="Custom Section 194C statutory lines..."
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Company Branding, Logo, Center Watermark & Stamp Manager */}
              <div className="md:col-span-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                  <p className="font-extrabold text-slate-900 flex items-center gap-1.5">
                    <ImagePlus className="w-4 h-4 text-[#0D47A1]" />
                    <span>Company Branding &amp; Stamp Manager (1-Click Global Apply Across All 4 Divisions &amp; PDFs)</span>
                  </p>
                  <span className="text-[11px] font-semibold text-slate-600">
                    Top-Left Logo · Center Watermark · Bottom-Right Stamp+Sign · Bottom-Left PAN Card
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Top-Left Corporate Logo */}
                  <div className="p-3 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-3">
                    <div className="space-y-1">
                      <p className="font-bold text-slate-900">Top-Left PDF &amp; Header Logo</p>
                      <p className="text-[11px] text-slate-600">
                        Custom Royal Blue Dolphin / D.R.C corporate logo (uses built-in vector logo if blank).
                      </p>
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          handleUploadBrandImage('logoDataUrl', 'Top-Left Corporate Logo', 320, e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => logoInputRef.current?.click()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold cursor-pointer"
                        >
                          <Upload className="w-3 h-3" /> Upload Logo
                        </button>
                        {compState.logoDataUrl && (
                          <button
                            type="button"
                            onClick={() => setCompState({ ...compState, logoDataUrl: '' })}
                            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                    </div>
                    {compState.logoDataUrl && (
                      <img
                        src={compState.logoDataUrl}
                        alt="Corporate Logo Preview"
                        className="h-16 w-16 object-contain rounded border border-slate-300 bg-white p-1 shrink-0"
                      />
                    )}
                  </div>

                  {/* Center PDF Watermark */}
                  <div className="p-3 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-3">
                    <div className="space-y-1">
                      <p className="font-bold text-slate-900">PDF Center Background Watermark (10% Opacity)</p>
                      <p className="text-[11px] text-slate-600">
                        Custom Twin-Dolphin Heart D.R.C center watermark for all 4 divisions.
                      </p>
                      <input
                        ref={watermarkInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          handleUploadBrandImage('watermarkDataUrl', 'PDF Center Watermark', 480, e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => watermarkInputRef.current?.click()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer"
                        >
                          <Upload className="w-3 h-3" /> Upload Watermark
                        </button>
                        {compState.watermarkDataUrl && (
                          <button
                            type="button"
                            onClick={() => setCompState({ ...compState, watermarkDataUrl: '' })}
                            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                    </div>
                    {compState.watermarkDataUrl && (
                      <img
                        src={compState.watermarkDataUrl}
                        alt="Center Watermark Preview"
                        className="h-16 w-16 object-contain rounded border border-slate-300 bg-white p-1 opacity-75 shrink-0"
                      />
                    )}
                  </div>
                </div>

                {/* Company Stamp & Digital Signature Upload */}
                <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="font-bold text-slate-900 flex items-center gap-1.5">
                      <ImagePlus className="w-4 h-4 text-blue-700" />
                      <span>Company Stamp &amp; Digital Signature (Bottom-Right of Bill, LR &amp; Quotation)</span>
                    </p>
                    <p className="text-[11px] text-slate-600">
                      Section 194C Declarations strictly display only the Top-Left DRC Logo + Proprietor Signature &amp; Round Seal as required.
                    </p>
                    <input
                      ref={stampInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        handleUploadStamp(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => stampInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Upload Custom Stamp / Signature
                      </button>
                      {compState.customStampDataUrl && (
                        <button
                          type="button"
                          onClick={() => setCompState({ ...compState, customStampDataUrl: '' })}
                          className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                        >
                          Reset to Official Stamp
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <img
                      src={
                        compState.customStampDataUrl ||
                        '/assets/aistudio/WhatsApp_Image_2026-11-16_at_11.55.22_PM__2__3293db0a.jpeg'
                      }
                      alt="Active Stamp Preview"
                      className="h-20 w-24 object-contain rounded border border-slate-300 bg-white p-1"
                    />
                  </div>
                </div>
              </div>

              {/* Proprietor PAN Card Photo Upload (Right Side of 194C Declaration) */}
              <div className="md:col-span-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="font-bold text-slate-900 flex items-center gap-1.5">
                    <ImagePlus className="w-4 h-4 text-emerald-700" />
                    <span>Proprietor PAN Card Photo (Auto-Attached on Bottom-Left of Sec 194C Declaration)</span>
                  </p>
                  <p className="text-[11px] text-slate-600">
                    Optional override for Subhajit Saha PAN card image (compressed &lt;440KB). Uses built-in PAN scan if left empty.
                  </p>
                  <input
                    ref={panCardInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      handleUploadPanCard(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => panCardInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Upload PAN Card Photo
                    </button>
                    {compState.panCardPhotoDataUrl && (
                      <button
                        type="button"
                        onClick={() => setCompState({ ...compState, panCardPhotoDataUrl: '' })}
                        className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                      >
                        Reset Default PAN Scan
                      </button>
                    )}
                  </div>
                </div>
                {compState.panCardPhotoDataUrl && (
                  <img
                    src={compState.panCardPhotoDataUrl}
                    alt="Proprietor PAN Preview"
                    className="h-20 w-32 object-contain rounded border border-slate-300 bg-white p-1"
                  />
                )}
              </div>

              {/* Optional Sacred Dashboard Header Photos (Bhole Baba & Khatu Shyam Ji) */}
              <div className="md:col-span-3 p-3.5 rounded-lg bg-amber-50/60 border border-amber-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    <span>Dashboard Top-Center Sacred Blessing Photos (Bhole Baba &amp; Khatu Shyam Ji — Optional Custom Upload)</span>
                  </p>
                  <span className="text-[11px] font-semibold text-amber-900">
                    Shown side-by-side at top-center immediately after login
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Bhole Baba Slot */}
                  <div className="p-3 rounded-lg bg-white border border-amber-200 flex items-center justify-between gap-3">
                    <div className="space-y-1.5">
                      <p className="font-bold text-slate-900">1. Bhole Baba (Lord Shiva — Blessing Hand)</p>
                      <input
                        ref={bholeBabaInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          handleUploadSacredPhoto('bholeBabaPhotoDataUrl', 'Bhole Baba', e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => bholeBabaInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Upload Custom Photo
                        </button>
                        {compState.bholeBabaPhotoDataUrl && (
                          <button
                            type="button"
                            onClick={() => void handleResetSacredPhoto('bholeBabaPhotoDataUrl', 'Bhole Baba')}
                            className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                    </div>
                    <img
                      src={compState.bholeBabaPhotoDataUrl || DEFAULT_BHOLE_BABA_IMAGE}
                      alt="Bhole Baba Header Preview"
                      referrerPolicy="no-referrer"
                      className="h-16 w-16 object-cover rounded-lg border-2 border-amber-400 bg-amber-50 shrink-0"
                    />
                  </div>

                  {/* Khatu Shyam Ji Slot */}
                  <div className="p-3 rounded-lg bg-white border border-amber-200 flex items-center justify-between gap-3">
                    <div className="space-y-1.5">
                      <p className="font-bold text-slate-900">2. Khatu Shyam Ji (Blessing Hand)</p>
                      <input
                        ref={khatuShyamInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          handleUploadSacredPhoto('khatuShyamPhotoDataUrl', 'Khatu Shyam Ji', e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => khatuShyamInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Upload Custom Photo
                        </button>
                        {compState.khatuShyamPhotoDataUrl && (
                          <button
                            type="button"
                            onClick={() => void handleResetSacredPhoto('khatuShyamPhotoDataUrl', 'Khatu Shyam Ji')}
                            className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                    </div>
                    <img
                      src={compState.khatuShyamPhotoDataUrl || DEFAULT_KHATU_SHYAM_IMAGE}
                      alt="Khatu Shyam Ji Header Preview"
                      referrerPolicy="no-referrer"
                      className="h-16 w-16 object-cover rounded-lg border-2 border-amber-400 bg-amber-50 shrink-0"
                    />
                  </div>
                </div>
              </div>
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] text-slate-600">
                <Wrench className="w-3.5 h-3.5 text-emerald-700" />
                <span>
                  90-Day Auto-Fix &amp; Thermal Cooling:{' '}
                  <strong>
                    {getLast90DayMaintenanceTimestamp()
                      ? new Date(getLast90DayMaintenanceTimestamp()!).toLocaleDateString('en-IN')
                      : 'Ready'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={handleRunManualAutoFix}
                  className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                >
                  Run System Auto-Fix &amp; Clean Now
                </button>
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                Save Company, Security, Banks &amp; Stamp Settings
              </button>
            </div>
          </form>

          {/* Dropdown Master (All-India Non-Liquid Goods, States/GST Codes, Districts, Modes & Credit Days) */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <ListChecks className="w-4 h-4 text-amber-300" />
                <span>Dropdown Master (All-India Non-Liquid Goods, States, Districts &amp; Modes)</span>
              </div>
              <span className="text-[11px] text-blue-100">
                Live synced across all 50+ branches · Add, Edit, or Delete any option
              </span>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2.5">
                {[
                  { key: 'goodsTypes', label: 'Material / Goods' },
                  { key: 'packageModes', label: 'Package Modes' },
                  { key: 'rateModes', label: 'Rate Modes' },
                  { key: 'deliveryPlaces', label: 'Destinations / Delivery' },
                  { key: 'driverExpenses', label: 'Driver Expenses' },
                  { key: 'invoiceExpenses', label: 'Invoice Expenses' },
                  { key: 'invoiceDescriptions', label: 'Invoice Descriptions' },
                  { key: 'costCenters', label: 'Cost Centers' },
                  { key: 'plantCodes', label: 'Plant Codes' },
                  { key: 'accountGroups', label: 'Group Accounts' },
                  { key: 'states', label: 'States / Countries (GST)' },
                  { key: 'districts', label: 'Districts (by State)' },
                  { key: 'creditDays', label: 'Credit Day Presets' },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setDdTab(tab.key as MasterTabKey);
                      setDdSearch('');
                      setDdEditingItem(null);
                    }}
                    className={`px-3 py-1.5 rounded-md font-bold cursor-pointer transition-colors ${
                      ddTab === tab.key
                        ? 'bg-[#0D47A1] text-white shadow-sm'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {ddTab === 'creditDays' ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Add Credit Day Preset (Days)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={ddNewCreditDay}
                        onChange={(e) => setDdNewCreditDay(e.target.value)}
                        placeholder="e.g. 45"
                        className="w-32 px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleAddCreditPreset}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Preset
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeCreditPresets.map((d) => (
                      <div
                        key={d}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 font-bold text-slate-800"
                      >
                        <span className="font-mono-num">{d} Days</span>
                        {activeCreditPresets.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveCreditPreset(d)}
                            className="text-slate-400 hover:text-red-600 cursor-pointer"
                            title={`Remove ${d} Days`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end gap-2">
                    {ddTab === 'districts' && (
                      <div className="min-w-[210px]">
                        <label className="block font-semibold text-slate-700 mb-1">
                          Select State / UT / Country
                        </label>
                        <SearchableSelect
                          ariaLabel="Select State / UT / Country"
                          value={ddSelectedState}
                          onChange={setDdSelectedState}
                          options={effectiveStates}
                          triggerClassName="!py-1.5 !font-semibold"
                          searchPlaceholder="Search state A-Z..."
                        />
                      </div>
                    )}
                    <div className="flex-1 min-w-[200px]">
                      <label className="block font-semibold text-slate-700 mb-1">
                        Add New Entry
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={ddNewItem}
                          onChange={(e) => setDdNewItem(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleDdAddItem();
                            }
                          }}
                          placeholder="Type new option name & click Add..."
                          className="flex-1 px-2.5 py-1.5 rounded border border-slate-300"
                        />
                        <button
                          type="button"
                          onClick={handleDdAddItem}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Option
                        </button>
                      </div>
                    </div>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                      <input
                        type="text"
                        value={ddSearch}
                        onChange={(e) => setDdSearch(e.target.value)}
                        placeholder={`Filter ${activeDropdownItems.length} items...`}
                        className="pl-8 pr-3 py-1.5 rounded border border-slate-300 bg-white w-48"
                      />
                    </div>
                    {ddTab !== 'districts' && (
                      <button
                        type="button"
                        onClick={handleDdResetCategory}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Reset Defaults
                      </button>
                    )}
                  </div>

                  <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {activeDropdownItems.length === 0 ? (
                      <div className="p-4 text-center text-slate-400">
                        No options match your search filter.
                      </div>
                    ) : (
                      activeDropdownItems.map((item) => {
                        const isEditing = ddEditingItem === item;
                        return (
                          <div
                            key={item}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 hover:bg-slate-50"
                          >
                            {isEditing ? (
                              <div className="flex-1 flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={ddEditingText}
                                  onChange={(e) => setDdEditingText(e.target.value)}
                                  className="flex-1 px-2 py-1 rounded border border-blue-400 text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleDdSaveEdit(item)}
                                  className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDdEditingItem(null);
                                    setDdEditingText('');
                                  }}
                                  className="px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <>
                                <span className="font-medium text-slate-800 truncate">{item}</span>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDdEditingItem(item);
                                      setDdEditingText(item);
                                    }}
                                    className="p-1 rounded text-blue-700 hover:bg-blue-50 cursor-pointer"
                                    title="Edit option"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDdDeleteItem(item)}
                                    className="p-1 rounded text-slate-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                                    title="Delete option"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Smart Bulk Data Import (Excel / CSV) */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-emerald-700 to-emerald-800 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <FileSpreadsheet className="w-4 h-4" />
                <span>Smart Bulk Historical Data Import (.xlsx / .xls / .csv)</span>
              </div>
              <span className="text-[11px] text-emerald-100">
                Import FY 2025-26 or FY 2026-27 Parties, Trucks, LRs, Bills &amp; Ledgers
              </span>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[205px]">
                  <label className="block font-semibold text-slate-700 mb-1">Record Type</label>
                  <SearchableSelect
                    ariaLabel="Import Record Type"
                    value={importEntity}
                    onChange={(val) => {
                      setImportEntity(val as ImportEntityType);
                      setParsedImport(null);
                    }}
                    options={[
                      { value: 'consignments', label: 'Consignments / LRs' },
                      { value: 'transactions', label: 'Ledgers / Vouchers' },
                      { value: 'parties', label: 'Party / Customer Master' },
                      { value: 'invoices', label: 'Tax Invoices / Bills' },
                      { value: 'vehicles', label: 'Vehicle Fleet Master' },
                    ]}
                    triggerClassName="!py-1.5 !font-semibold"
                  />
                </div>
                <div className="min-w-[140px]">
                  <label className="block font-semibold text-slate-700 mb-1">Target Financial Year</label>
                  <SearchableSelect
                    ariaLabel="Import Target Financial Year"
                    value={importTargetFy}
                    onChange={setImportTargetFy}
                    options={fyChoices}
                    triggerClassName="!py-1.5 !font-mono-num !font-bold"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => downloadSampleImportTemplate(importEntity)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Sample Template (.xlsx)
                </button>
                <input
                  ref={excelInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    handleExcelFileSelected(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => excelInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Select Excel / CSV File
                </button>
              </div>

              {parsedImport && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      Ready to import {parsedImport.records.length} rows from "{parsedImport.fileName}" into{' '}
                      <span className="text-emerald-700">{importTargetFy}</span>
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setParsedImport(null)}
                        className="px-3 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={importing}
                        onClick={handleConfirmBulkImport}
                        className="px-4 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-60"
                      >
                        {importing ? 'Importing...' : `Import ${parsedImport.records.length} Records`}
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded bg-white">
                    <table className="w-full text-[11px] text-left border-collapse">
                      <thead className="bg-slate-100 text-slate-700">
                        <tr>
                          {parsedImport.previewHeaders.map((h) => (
                            <th key={h} className="px-2 py-1 border-b border-slate-200">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {parsedImport.previewRows.map((row, idx) => (
                          <tr key={idx}>
                            {row.map((cell, ci) => (
                              <td key={ci} className="px-2 py-1 font-mono-num">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Closing-to-Opening Balance Carry Forward Engine */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1E3A8A] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <ArrowRightLeft className="w-4 h-4 text-amber-300" />
                <span>Closing-to-Opening Balance Carry Forward ({carrySourceFy} &rarr; {carryTargetFy})</span>
              </div>
              <span className="text-[11px] text-blue-100">
                Cash Closing: ₹{formatINR(closingPreview.cashClosing)} · PNB Bank Closing: ₹{formatINR(closingPreview.bankClosing)}
              </span>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[140px]">
                    <label className="block font-semibold text-slate-700 mb-1">From Source FY</label>
                    <SearchableSelect
                      ariaLabel="From Source FY"
                      value={carrySourceFy}
                      onChange={setCarrySourceFy}
                      options={fyChoices}
                      triggerClassName="!py-1.5 !font-mono-num !font-bold"
                    />
                  </div>
                  <div className="min-w-[180px]">
                    <label className="block font-semibold text-slate-700 mb-1">To Target FY (Opening Balance)</label>
                    <SearchableSelect
                      ariaLabel="To Target FY"
                      value={carryTargetFy}
                      onChange={setCarryTargetFy}
                      options={fyChoices}
                      triggerClassName="!py-1.5 !font-mono-num !font-bold"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCarryForwardBalances}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white font-bold cursor-pointer"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Carry Forward Closing Balances to {carryTargetFy} Opening Balances
                </button>
              </div>

              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0">
                    <tr>
                      <th className="py-1.5 px-3">Account / Party Name</th>
                      <th className="py-1.5 px-3">Category</th>
                      <th className="py-1.5 px-3 text-right">Opening ({carrySourceFy})</th>
                      <th className="py-1.5 px-3 text-right">Debits</th>
                      <th className="py-1.5 px-3 text-right">Credits</th>
                      <th className="py-1.5 px-3 text-right">Closing ({carrySourceFy})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {closingPreview.rows.map((r) => (
                      <tr key={r.partyId}>
                        <td className="py-1.5 px-3 font-semibold">{r.partyName}</td>
                        <td className="py-1.5 px-3 text-slate-500">{r.partyType}</td>
                        <td className="py-1.5 px-3 text-right font-mono-num">
                          ₹{formatINR(r.openingBalance)} {r.openingType}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono-num">₹{formatINR(r.fyDebits)}</td>
                        <td className="py-1.5 px-3 text-right font-mono-num">₹{formatINR(r.fyCredits)}</td>
                        <td className="py-1.5 px-3 text-right font-mono-num font-bold text-blue-800">
                          ₹{formatINR(r.closingBalance)} {r.closingType}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Raw DBF Archive Viewer Modal (Zero-Loss Last 2 Years FoxPro Tables) */}
      {rawArchiveOpen && (() => {
        const currentTable =
          rawArchiveTables.find((t) => t.fileName === rawArchiveSelectedTable) || rawArchiveTables[0];
        const q = rawArchiveSearch.trim().toLowerCase();
        const filteredRows = currentTable
          ? q
            ? currentTable.rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
            : currentTable.rows
          : [];
        const pageSize = 50;
        const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
        const safePage = Math.min(rawArchivePage, totalPages);
        const pageRows = filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize);

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-3 sm:p-5">
            <div className="w-full max-w-6xl max-h-[90vh] flex flex-col bg-white rounded-xl border border-slate-300 shadow-2xl overflow-hidden text-xs">
              <div className="bg-slate-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-amber-300 shrink-0" />
                  <div>
                    <h3 className="text-sm font-extrabold">
                      Raw FoxPro (.DBF) Zero-Loss Archive Viewer
                    </h3>
                    <p className="text-[11px] text-slate-300">
                      100% Untruncated Columns Preserved in IndexedDB ({rawArchiveTables.length} table(s))
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={cleaningParties}
                    onClick={() => void handleAutoSortAllDbfRoles()}
                    className="px-3 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold cursor-pointer disabled:opacity-60"
                  >
                    {cleaningParties ? 'Sorting...' : '🧹 Auto-Sort All DBF Data to Exact Roles'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRawArchiveOpen(false)}
                    className="px-3 py-1 rounded bg-white/15 hover:bg-white/25 text-white font-bold cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>

              {rawArchiveTables.length === 0 ? (
                <div className="p-8 text-center text-slate-600">
                  No `.DBF` archive stored yet. Use <strong>Auto-Collect Old Data</strong> to scan your legacy FoxPro folder.
                </div>
              ) : (
                <>
                  <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-[240px]">
                      <SearchableSelect
                        ariaLabel="Select DBF Table"
                        value={currentTable?.fileName || ''}
                        onChange={(val) => {
                          setRawArchiveSelectedTable(val);
                          setRawArchivePage(1);
                        }}
                        options={rawArchiveTables.map((t) => ({
                          value: t.fileName,
                          label: `${t.fileName} (${t.activeRows} rows · ${t.tableKind})`,
                        }))}
                        triggerClassName="!py-1.5 !font-mono-num !font-bold"
                      />
                    </div>
                    <div className="relative flex-1 min-w-[200px] max-w-sm">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                      <input
                        type="text"
                        value={rawArchiveSearch}
                        onChange={(e) => {
                          setRawArchiveSearch(e.target.value);
                          setRawArchivePage(1);
                        }}
                        placeholder="Search any field or text in table..."
                        className="w-full pl-8 pr-3 py-1.5 rounded border border-slate-300 bg-white"
                      />
                    </div>
                    <div className="text-[11px] font-mono-num font-bold text-slate-700">
                      Showing {filteredRows.length} active rows (Page {safePage}/{totalPages})
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto">
                    <table className="w-full text-[11px] text-left border-collapse">
                      <thead className="bg-slate-100 text-slate-800 sticky top-0 z-10">
                        <tr>
                          <th className="px-2 py-1.5 border-b border-r border-slate-200 font-mono-num">#</th>
                          {(currentTable?.fields || []).map((f) => (
                            <th key={f} className="px-2 py-1.5 border-b border-r border-slate-200 font-mono-num whitespace-nowrap">
                              {f}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pageRows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-blue-50/40">
                            <td className="px-2 py-1 border-r border-slate-100 font-mono-num text-slate-400">
                              {(safePage - 1) * pageSize + idx + 1}
                            </td>
                            {(currentTable?.fields || []).map((f) => (
                              <td key={f} className="px-2 py-1 border-r border-slate-100 font-mono-num whitespace-nowrap">
                                {String(row[f] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setRawArchivePage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 font-bold cursor-pointer"
                    >
                      Previous 50
                    </button>
                    <span className="font-mono-num font-bold text-slate-700">
                      Page {safePage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setRawArchivePage((p) => Math.min(totalPages, p + 1))}
                      className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 font-bold cursor-pointer"
                    >
                      Next 50
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export const BackupSettingsModule = React.memo(BackupSettingsModuleInner);
