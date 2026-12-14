import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  MASTER_ADMIN_EMAIL,
  OperationType,
} from './firebase';
import {
  deleteIdbObject,
  loadAllCollectionsFromIdb,
  saveAllCollectionsToIdb,
  saveCollectionToIdb,
} from './indexedDbStore';
import {
  clearOfflineSyncQueue,
  enqueueOfflineOp,
  flushOfflineSyncQueue,
  markCloudSyncedNow,
  registerOfflineQueueAuthHeadersProvider,
} from './offlineSyncQueue';
import {
  appendImmutableJournalEntry,
  enqueueAppsScriptSync,
  wipeIndestructibleJournalAndQueue,
} from './indestructibleStorage';
import { SheetAccessLevel, SheetPermissionKey, StaffAccount } from '../types/erp';
import {
  getDynamicFinancialYear,
  isAllFinancialYears,
  normalizeFyLabel,
  resolveSaveFinancialYear,
} from './formatters';

function normalizePersistedFyInPayload(obj: Record<string, unknown>): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return obj;
  if ('financialYear' in obj && isAllFinancialYears(String(obj.financialYear || ''))) {
    const dateHint = String(
      obj.cnDate ||
        obj.invoiceDate ||
        obj.txDate ||
        obj.quotationDate ||
        obj.receiptDate ||
        obj.docketDate ||
        obj.declarationDate ||
        obj.entryDate ||
        ''
    );
    return {
      ...obj,
      financialYear: resolveSaveFinancialYear(undefined, dateHint),
    };
  }
  return obj;
}

export type CounterSerialType = 'cn' | 'invoice' | 'quotation' | 'tx';

export interface CustomAuthSession {
  userId: string;
  displayName: string;
  role: string;
  isMasterAdmin: boolean;
  branchCode: string;
  workspaceUid: string;
  staffAccount: StaffAccount | null;
  loggedInAt: number;
  adminToken?: string;
  sessionToken?: string;
}

const SESSION_STORAGE_KEY = 'drc_erp_auth_session_v1';
const CACHE_STORAGE_KEY = 'drc_erp_offline_cache_v1';
const LEGACY_LOCAL_ADMIN_STORAGE_KEY = 'drc_erp_local_admin_v1';
const LOCAL_ADMIN_V2_KEY = 'drc_erp_local_admin_v2';

// Module-memory bearer token only — never written to localStorage or sessionStorage
let inMemoryErpToken: string | null = null;

export function getInMemoryErpToken(): string | null {
  return inMemoryErpToken;
}

export function hasActiveAdminSessionToken(): boolean {
  return Boolean(inMemoryErpToken);
}

export function getErpAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (inMemoryErpToken) {
    return {
      ...extra,
      Authorization: `Bearer ${inMemoryErpToken}`,
    };
  }
  return { ...extra };
}

registerOfflineQueueAuthHeadersProvider(getErpAuthHeaders);

interface StoredHashedLocalAdmin {
  userId: string;
  salt: string;
  digestHex: string;
}

function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

function hashLocalAdminSecret(salt: string, pwd: string): string {
  return sha256HexSync(`drc_admin_v2:${salt}:${pwd}`);
}

function makeLocalSalt(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint8Array(12);
      crypto.getRandomValues(arr);
      return Array.from(arr)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

const DEFAULT_LOCAL_ADMIN_UID = 'admin';
const DEFAULT_LOCAL_ADMIN_SECRET = 'admin123';

const BUILTIN_DEFAULT_STAFF: StaffAccount[] = [
  {
    id: 'staff_0',
    staffCode: 'DRC-STAFF-01',
    displayName: 'Amitava Sen (Howrah Billing)',
    role: 'Billing',
    branchCode: 'HOWRAH',
    pinHash: '1234',
    active: true,
    permissions: ['dashboard', 'lr', 'billing', 'reports'],
    ownerUid: 'drc_master_workspace',
  },
  {
    id: 'staff_1',
    staffCode: 'DRC-STAFF-02',
    displayName: 'Suman Chatterjee (Siliguri Accounts)',
    role: 'Accounts',
    branchCode: 'SILIGURI',
    pinHash: '5678',
    active: true,
    permissions: ['dashboard', 'lorryHire', 'accounts', 'reports', 'mis'],
    ownerUid: 'drc_master_workspace',
  },
];

function createHashedLocalAdminRecord(userId: string, plainPwd: string): StoredHashedLocalAdmin {
  const salt = makeLocalSalt();
  return {
    userId: userId.trim() || DEFAULT_LOCAL_ADMIN_UID,
    salt,
    digestHex: hashLocalAdminSecret(salt, plainPwd),
  };
}

function verifyHashedLocalAdminSecret(record: StoredHashedLocalAdmin, candidatePwd: string): boolean {
  return hashLocalAdminSecret(record.salt, candidatePwd) === record.digestHex;
}

export function ensureLocalAdminCreds(): StoredHashedLocalAdmin {
  try {
    // Migrate & remove any legacy plaintext credential entry
    const legacyRaw = localStorage.getItem(LEGACY_LOCAL_ADMIN_STORAGE_KEY);
    if (legacyRaw) {
      try {
        const leg = JSON.parse(legacyRaw) as { userId?: string; password?: string };
        if (leg?.userId && leg?.password) {
          const migrated = createHashedLocalAdminRecord(leg.userId, leg.password);
          localStorage.setItem(LOCAL_ADMIN_V2_KEY, JSON.stringify(migrated));
        }
      } catch {
        // Ignore malformed legacy entry
      }
      localStorage.removeItem(LEGACY_LOCAL_ADMIN_STORAGE_KEY);
    }

    const raw = localStorage.getItem(LOCAL_ADMIN_V2_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredHashedLocalAdmin>;
      if (
        parsed &&
        typeof parsed.userId === 'string' &&
        parsed.userId.trim() &&
        typeof parsed.salt === 'string' &&
        typeof parsed.digestHex === 'string' &&
        parsed.digestHex.length === 64
      ) {
        return {
          userId: parsed.userId.trim(),
          salt: parsed.salt,
          digestHex: parsed.digestHex,
        };
      }
    }
    const fresh = createHashedLocalAdminRecord(DEFAULT_LOCAL_ADMIN_UID, DEFAULT_LOCAL_ADMIN_SECRET);
    localStorage.setItem(LOCAL_ADMIN_V2_KEY, JSON.stringify(fresh));
    return fresh;
  } catch {
    return createHashedLocalAdminRecord(DEFAULT_LOCAL_ADMIN_UID, DEFAULT_LOCAL_ADMIN_SECRET);
  }
}

function saveLocalAdminCreds(userId: string, plainPwd: string): void {
  try {
    const hashed = createHashedLocalAdminRecord(userId, plainPwd);
    localStorage.setItem(LOCAL_ADMIN_V2_KEY, JSON.stringify(hashed));
    localStorage.removeItem(LEGACY_LOCAL_ADMIN_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function buildAdminSession(userId: string): CustomAuthSession {
  return {
    userId,
    displayName: 'Master Admin',
    role: 'Admin',
    isMasterAdmin: true,
    branchCode: 'ALL',
    workspaceUid: 'drc_master_workspace',
    staffAccount: null,
    loggedInAt: Date.now(),
  };
}

// ============================================================================
// Client Auth Session Persistence (Windows / Android / Vercel / Preview Safe)
// ============================================================================

export function loadSavedErpSession(): CustomAuthSession | null {
  try {
    // Enforce mandatory Login Lock across fresh Windows/Android/Tablet launches:
    // keep session metadata in sessionStorage only, never storing bearer tokens in web storage.
    localStorage.removeItem(SESSION_STORAGE_KEY);
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CustomAuthSession;
    if (!parsed || !parsed.userId || !parsed.workspaceUid) return null;
    if (parsed.adminToken || parsed.sessionToken) {
      if (!inMemoryErpToken) {
        inMemoryErpToken = parsed.adminToken || parsed.sessionToken || null;
      }
      const cleanCopy: CustomAuthSession = { ...parsed };
      delete cleanCopy.adminToken;
      delete cleanCopy.sessionToken;
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(cleanCopy));
      return cleanCopy;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveErpSession(session: CustomAuthSession): void {
  const token = session.adminToken || session.sessionToken;
  if (token) {
    inMemoryErpToken = token;
  }
  try {
    const cleanCopy: CustomAuthSession = { ...session };
    delete cleanCopy.adminToken;
    delete cleanCopy.sessionToken;
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(cleanCopy));
  } catch {
    // Ignore storage quota issues
  }
}

export function clearErpSession(): void {
  inMemoryErpToken = null;
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      // Ignore
    }
    eventSource = null;
  }
  initialFetchPromise = null;
  serverLoaded = false;
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
  if (typeof fetch === 'function') {
    void fetch('/api/erp/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => {});
  }
}

export function getStaffSheetAccess(
  session: CustomAuthSession | null,
  staffList: StaffAccount[],
  sheetKey: SheetPermissionKey
): SheetAccessLevel {
  if (!session) return 'blocked';
  if (session.isMasterAdmin || session.role === 'Admin') return 'edit';

  const latestStaff =
    staffList.find(
      (s) =>
        s.id === session.staffAccount?.id ||
        s.staffCode.toLowerCase() === session.userId.toLowerCase()
    ) || session.staffAccount;

  if (!latestStaff || latestStaff.active === false) return 'blocked';

  if (latestStaff.sheetPermissions && latestStaff.sheetPermissions[sheetKey]) {
    return latestStaff.sheetPermissions[sheetKey] as SheetAccessLevel;
  }

  // Backward-compatible fallback to legacy permissions[] when granular matrix wasn't explicitly customized yet
  const legacyMap: Record<SheetPermissionKey, string> = {
    lr: 'lr',
    billing: 'billing',
    lorryHire: 'lorryHire',
    commission: 'lorryHire',
    accounts: 'accounts',
    master: 'master',
    bankImport: 'accounts',
    reports: 'reports',
    quotations: 'billing',
    declarations: 'billing',
    settings: 'settings',
  };
  const legacyKey = legacyMap[sheetKey];
  if (latestStaff.permissions?.includes(legacyKey as never)) {
    return latestStaff.role === 'Viewer' ? 'view' : 'edit';
  }
  return 'blocked';
}

export function verifySessionPasswordInstant(
  session: CustomAuthSession,
  staffAccount: StaffAccount | null,
  password: string
): boolean {
  const cleanPassword = String(password || '').trim();
  if (!cleanPassword) return false;
  if (staffAccount && staffAccount.pinHash) {
    if (String(staffAccount.pinHash) === cleanPassword) return true;
  }
  const localAdmin = ensureLocalAdminCreds();
  if (session.isMasterAdmin && verifyHashedLocalAdminSecret(localAdmin, cleanPassword)) {
    return true;
  }
  loadOfflineCache();
  const cachedStaff = (collectionState.get('staff_accounts') as StaffAccount[] | undefined) || [];
  const staffPool = cachedStaff.length > 0 ? cachedStaff : BUILTIN_DEFAULT_STAFF;
  const matched = staffPool.find(
    (s) =>
      s.active !== false &&
      Boolean(s.pinHash) &&
      String(s.staffCode || '').trim().toLowerCase() === String(session.userId || '').trim().toLowerCase() &&
      String(s.pinHash) === cleanPassword
  );
  return Boolean(matched);
}

export async function loginWithCredentials(
  userId: string,
  password: string
): Promise<CustomAuthSession> {
  const cleanUserId = String(userId || '').trim();
  const cleanPassword = String(password || '').trim();

  if (!cleanUserId || !cleanPassword) {
    throw new Error('Please enter both User ID and Password.');
  }

  // Always auto-initialize hashed default Master Admin credentials in fresh browser localStorage
  const localAdmin = ensureLocalAdminCreds();

  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 1800) : null;
    let res: Response;
    try {
      res = await fetch('/api/erp/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: cleanUserId, password: cleanPassword }),
        signal: controller?.signal,
      });
    } finally {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        erpAuth?: boolean;
        session?: CustomAuthSession;
        error?: string;
      };

      if (res.ok && json.session) {
        if (json.session.isMasterAdmin) {
          saveLocalAdminCreds(json.session.userId, cleanPassword);
        }
        saveErpSession(json.session);
        return json.session;
      }

      // Only treat genuine ERP API rejections (erpAuth: true) as credential errors.
      // Static hosts (e.g. Vercel 404/405 JSON responses) fall cleanly to localStorage auth!
      if (json.erpAuth === true && res.status >= 400 && res.status < 500) {
        throw new Error(json.error || 'Invalid User ID or Password.');
      }
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.name !== 'AbortError' &&
      !/Failed to fetch|NetworkError|Load failed|fetch|JSON|Unexpected token|aborted/i.test(err.message)
    ) {
      throw err;
    }
  }

  // Offline / Static Fallback Auth (Vercel static build / offline PWA)
  const isDefaultPair =
    cleanUserId.toLowerCase() === DEFAULT_LOCAL_ADMIN_UID &&
    cleanPassword === DEFAULT_LOCAL_ADMIN_SECRET;
  const matchesLocalAdmin =
    cleanUserId.toLowerCase() === localAdmin.userId.toLowerCase() &&
    verifyHashedLocalAdminSecret(localAdmin, cleanPassword);

  if (matchesLocalAdmin || (isDefaultPair && verifyHashedLocalAdminSecret(localAdmin, DEFAULT_LOCAL_ADMIN_SECRET))) {
    const effectiveUid = matchesLocalAdmin ? localAdmin.userId : DEFAULT_LOCAL_ADMIN_UID;
    const session = buildAdminSession(effectiveUid);
    saveErpSession(session);
    return session;
  }

  loadOfflineCache();
  const cachedStaff = (collectionState.get('staff_accounts') as StaffAccount[] | undefined) || [];
  const staffPool = cachedStaff.length > 0 ? cachedStaff : BUILTIN_DEFAULT_STAFF;
  const matched = staffPool.find(
    (s) =>
      s.active !== false &&
      Boolean(s.pinHash) &&
      String(s.staffCode || '').trim().toLowerCase() === cleanUserId.toLowerCase() &&
      String(s.pinHash) === cleanPassword
  );
  if (matched) {
    const offlineStaffSession: CustomAuthSession = {
      userId: matched.staffCode,
      displayName: matched.displayName || matched.staffCode,
      role: matched.role || 'Staff',
      isMasterAdmin: matched.role === 'Admin',
      branchCode: matched.branchCode || 'ALL',
      workspaceUid: 'drc_master_workspace',
      staffAccount: matched,
      loggedInAt: Date.now(),
    };
    saveErpSession(offlineStaffSession);
    return offlineStaffSession;
  }

  throw new Error('Invalid User ID or Password. Check credentials or sign in as Master Admin.');
}

export async function resetAdminToDefaultAndLogin(): Promise<CustomAuthSession> {
  try {
    const res = await fetch('/api/erp/auth/reset-admin-default', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        erpAuth?: boolean;
        session?: CustomAuthSession;
        error?: string;
      };
      if (res.ok && json.session) {
        saveLocalAdminCreds(DEFAULT_LOCAL_ADMIN_UID, DEFAULT_LOCAL_ADMIN_SECRET);
        saveErpSession(json.session);
        return json.session;
      }
      if (json.erpAuth === true && res.status >= 400 && res.status < 500) {
        throw new Error(json.error || 'Admin reset requires Master Admin authorization.');
      }
    }
  } catch (err) {
    if (
      err instanceof Error &&
      !/Failed to fetch|NetworkError|Load failed|fetch|JSON|Unexpected token|aborted/i.test(err.message)
    ) {
      throw err;
    }
  }

  // Offline / static environments fallback (only when default admin credentials are still active)
  const localAdmin = ensureLocalAdminCreds();
  const isLocalDefault =
    localAdmin.userId.toLowerCase() === DEFAULT_LOCAL_ADMIN_UID &&
    verifyHashedLocalAdminSecret(localAdmin, DEFAULT_LOCAL_ADMIN_SECRET);
  if (!isLocalDefault) {
    throw new Error('Custom Master Admin password is active. Sign in with your Master Admin password first.');
  }
  saveLocalAdminCreds(DEFAULT_LOCAL_ADMIN_UID, DEFAULT_LOCAL_ADMIN_SECRET);
  const session = buildAdminSession(DEFAULT_LOCAL_ADMIN_UID);
  saveErpSession(session);
  return session;
}

export async function getAuthLoginConfig(): Promise<{
  isDefaultAdmin: boolean;
  adminUserIdHint: string;
}> {
  const localAdmin = ensureLocalAdminCreds();
  const localIsDefault =
    localAdmin.userId.toLowerCase() === DEFAULT_LOCAL_ADMIN_UID &&
    verifyHashedLocalAdminSecret(localAdmin, DEFAULT_LOCAL_ADMIN_SECRET);
  try {
    const res = await fetch('/api/erp/auth/config', { cache: 'no-store' });
    if (!res.ok) {
      return {
        isDefaultAdmin: localIsDefault,
        adminUserIdHint: localAdmin.userId,
      };
    }
    const json = (await res.json()) as { isDefaultAdmin?: boolean; adminUserIdHint?: string };
    return {
      isDefaultAdmin: json.isDefaultAdmin !== false,
      adminUserIdHint: json.adminUserIdHint || localAdmin.userId || DEFAULT_LOCAL_ADMIN_UID,
    };
  } catch {
    return {
      isDefaultAdmin: localIsDefault,
      adminUserIdHint: localAdmin.userId,
    };
  }
}

export async function updateMasterAdminCredentials(params: {
  currentPassword: string;
  newUserId: string;
  newPassword: string;
}): Promise<CustomAuthSession> {
  const cleanNewUid = params.newUserId.trim();
  const cleanNewPwd = params.newPassword.trim();
  try {
    const res = await fetch('/api/erp/auth/update-admin', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        session?: CustomAuthSession;
        error?: string;
      };

      if (res.ok && json.session) {
        saveLocalAdminCreds(json.session.userId, cleanNewPwd);
        saveErpSession(json.session);
        return json.session;
      }
      if (res.status >= 400 && res.status < 500) {
        throw new Error(json.error || 'Failed to update Master Admin credentials.');
      }
    }
  } catch (err) {
    if (err instanceof Error && !/Failed to fetch|NetworkError|Load failed/i.test(err.message)) {
      throw err;
    }
  }

  // Offline / static Vercel localStorage update
  const localAdmin = ensureLocalAdminCreds();
  if (!verifyHashedLocalAdminSecret(localAdmin, params.currentPassword.trim())) {
    throw new Error('Current Master Admin password is incorrect.');
  }
  saveLocalAdminCreds(cleanNewUid, cleanNewPwd);
  const updated = buildAdminSession(cleanNewUid);
  saveErpSession(updated);
  return updated;
}

// ============================================================================
// Real-Time SSE + Offline-Resilient Store Sync
// ============================================================================

type CollectionListener = (items: unknown[]) => void;

const collectionState = new Map<string, unknown[]>();
const collectionListeners = new Map<string, Set<CollectionListener>>();
let eventSource: EventSource | null = null;
let initialFetchPromise: Promise<void> | null = null;

let idbHydrationPromise: Promise<void> | null = null;
let serverLoaded = false;

function loadOfflineCache(): void {
  if (collectionState.size > 0) return;
  try {
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown[]>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        collectionState.set(k, v);
      }
    }
  } catch {
    // Ignore invalid cache
  }
}

function hydrateFromIndexedDb(): void {
  if (idbHydrationPromise) return;
  idbHydrationPromise = loadAllCollectionsFromIdb()
    .then((cached) => {
      if (serverLoaded) return;
      for (const [col, items] of Object.entries(cached)) {
        if (Array.isArray(items) && !collectionState.has(col)) {
          collectionState.set(col, items);
          const listeners = collectionListeners.get(col);
          if (listeners) {
            listeners.forEach((cb) => {
              try {
                cb(items);
              } catch {
                // Ignore listener error
              }
            });
          }
        }
      }
    })
    .catch(() => {
      // Ignore IndexedDB unavailability
    });
}

function saveOfflineCache(): void {
  try {
    const obj: Record<string, unknown[]> = {};
    for (const [k, v] of collectionState.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Quota exceeded on large datasets -> IndexedDB handles multi-MB persistence
  }
}

function notifyCollection(collectionName: string, items: unknown[]): void {
  collectionState.set(collectionName, items);
  saveOfflineCache();
  void saveCollectionToIdb(collectionName, items);
  const listeners = collectionListeners.get(collectionName);
  if (listeners) {
    listeners.forEach((cb) => {
      try {
        cb(items);
      } catch (err) {
        console.error(`Listener error on ${collectionName}:`, err);
      }
    });
  }
}

function extractEpochMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : 0;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
    const fn = (ts as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn() || 0;
  }
  return 0;
}

function mergeCollectionByTimestamp(
  localItems: unknown[] | undefined,
  incomingItems: unknown[]
): {
  merged: unknown[];
  newerLocalRecords: Array<Record<string, unknown>>;
} {
  const localArr = Array.isArray(localItems) ? localItems : [];
  if (localArr.length === 0) {
    return { merged: incomingItems, newerLocalRecords: [] };
  }

  const mergedMap = new Map<string, Record<string, unknown>>();
  const newerLocalRecords: Array<Record<string, unknown>> = [];

  for (const raw of incomingItems) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const id = String(rec.id || '').trim();
    if (id) mergedMap.set(id, rec);
  }

  for (const rawLocal of localArr) {
    if (!rawLocal || typeof rawLocal !== 'object') continue;
    const localRec = rawLocal as Record<string, unknown>;
    const id = String(localRec.id || '').trim();
    if (!id) continue;
    const remoteRec = mergedMap.get(id);
    if (!remoteRec) {
      mergedMap.set(id, localRec);
      newerLocalRecords.push(localRec);
      continue;
    }
    const localTs = extractEpochMillis(localRec.updatedAt) || extractEpochMillis(localRec.createdAt);
    const remoteTs = extractEpochMillis(remoteRec.updatedAt) || extractEpochMillis(remoteRec.createdAt);
    if (localTs > remoteTs) {
      mergedMap.set(id, { ...remoteRec, ...localRec });
      newerLocalRecords.push({ ...remoteRec, ...localRec });
    }
  }

  return {
    merged: Array.from(mergedMap.values()),
    newerLocalRecords,
  };
}

function applyFullState(state: Record<string, unknown>): Record<string, Array<Record<string, unknown>>> {
  const idbBatch: Record<string, unknown[]> = {};
  const newerLocalByCollection: Record<string, Array<Record<string, unknown>>> = {};
  for (const [key, val] of Object.entries(state)) {
    if (Array.isArray(val)) {
      const existing = collectionState.get(key);
      const { merged, newerLocalRecords } = mergeCollectionByTimestamp(existing, val);
      if (newerLocalRecords.length > 0) {
        newerLocalByCollection[key] = newerLocalRecords;
      }
      collectionState.set(key, merged);
      idbBatch[key] = merged;
      const listeners = collectionListeners.get(key);
      if (listeners) {
        listeners.forEach((cb) => {
          try {
            cb(merged);
          } catch (err) {
            console.error(`Listener error on ${key}:`, err);
          }
        });
      }
    }
  }
  saveOfflineCache();
  void saveAllCollectionsToIdb(idbBatch);
  return newerLocalByCollection;
}

/**
 * Forces a full 2-way instant sync between Windows/Android offline cache and server state:
 * 1) Flushes any queued local writes up.
 * 2) Pulls server state and merges strictly by newest `updatedAt` timestamp.
 * 3) Pushes any newer local/mobile edits back up so neither device loses work.
 */
export async function forceTwoWaySyncAndMerge(): Promise<{
  flushedQueue: number;
  mergedCollections: number;
  pushedLocalRecords: number;
}> {
  const flushRes = await flushOfflineSyncQueue();
  let mergedCollections = 0;
  let pushedLocalRecords = 0;

  try {
    const res = await fetch('/api/erp/state', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: getErpAuthHeaders(),
    });
    if (res.ok) {
      const json = (await res.json()) as { ok?: boolean; state?: Record<string, unknown> };
      if (json.state) {
        serverLoaded = true;
        const newerLocalByCol = applyFullState(json.state);
        mergedCollections = Object.keys(json.state).length;
        for (const [col, rows] of Object.entries(newerLocalByCol)) {
          if (rows.length > 0 && col !== 'settings') {
            try {
              const upRes = await fetch('/api/erp/bulk-upsert', {
                method: 'POST',
                credentials: 'same-origin',
                headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ collection: col, items: rows }),
              });
              if (upRes.ok) {
                pushedLocalRecords += rows.length;
              }
            } catch {
              // Offline queue covers any unreachable writes
            }
          }
        }
        markCloudSyncedNow();
      }
    }
  } catch {
    // Offline mode preserves local IndexedDB/localStorage safely
  }

  return {
    flushedQueue: flushRes.flushed,
    mergedCollections,
    pushedLocalRecords,
  };
}

async function ensureServerSyncStarted(): Promise<void> {
  loadOfflineCache();
  hydrateFromIndexedDb();

  if (!initialFetchPromise) {
    initialFetchPromise = fetch('/api/erp/state', {
      credentials: 'same-origin',
      headers: getErpAuthHeaders(),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { ok?: boolean; state?: Record<string, unknown> };
        if (json.state) {
          serverLoaded = true;
          applyFullState(json.state);
          markCloudSyncedNow();
          void flushOfflineSyncQueue();
        }
      })
      .catch(() => {
        // Offline mode continues cleanly from cached IndexedDB/localStorage state
      });
  }

  if (typeof window !== 'undefined' && typeof EventSource !== 'undefined' && !eventSource) {
    try {
      eventSource = new EventSource('/api/erp/stream', { withCredentials: true });
      eventSource.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            collection?: string;
            items?: unknown[];
            state?: Record<string, unknown>;
          };
          if (msg.type === 'full' && msg.state) {
            applyFullState(msg.state);
          } else if (msg.type === 'collection' && msg.collection && Array.isArray(msg.items)) {
            notifyCollection(msg.collection, msg.items);
          }
        } catch {
          // Ignore malformed keepalive events
        }
      };
      eventSource.onerror = () => {
        // EventSource automatically reconnects in background
      };
    } catch {
      // Ignore if EventSource unavailable
    }
  }
}

export function subscribeCollection<T>(
  collectionName: string,
  ownerUid: string,
  userEmail: string | null | undefined,
  onData: (items: T[]) => void
) {
  ensureServerSyncStarted();

  let set = collectionListeners.get(collectionName);
  if (!set) {
    set = new Set();
    collectionListeners.set(collectionName, set);
  }

  const listener: CollectionListener = (items) => {
    onData(items as T[]);
  };
  set.add(listener);

  // Immediately push cached state if available
  const existing = collectionState.get(collectionName);
  if (existing) {
    onData(existing as T[]);
  }

  // Live Firebase Firestore real-time mirror when Google account is verified
  let firestoreUnsub: (() => void) | null = null;
  if (auth.currentUser?.emailVerified) {
    try {
      const colRef = collection(db, collectionName);
      const q =
        userEmail === MASTER_ADMIN_EMAIL
          ? query(colRef)
          : query(colRef, where('ownerUid', '==', ownerUid));

      const toMillis = (val: unknown): number => {
        if (typeof val === 'number') return val;
        if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: unknown }).toMillis === 'function') {
          return (val as { toMillis: () => number }).toMillis();
        }
        return 0;
      };

      firestoreUnsub = onSnapshot(
        q,
        (snapshot) => {
          if (snapshot.empty) return;
          const localList = ([...(collectionState.get(collectionName) || [])] as Array<
            Record<string, unknown> & { id: string }
          >);
          const mergedMap = new Map<string, Record<string, unknown> & { id: string }>(
            localList.map((item) => [item.id, item])
          );
          let changed = false;
          snapshot.docs.forEach((snapDoc) => {
            const raw = snapDoc.data() as Record<string, unknown>;
            const remoteItem: Record<string, unknown> & { id: string } = {
              ...raw,
              id: snapDoc.id,
              createdAt: raw.createdAt ? toMillis(raw.createdAt) || raw.createdAt : undefined,
              updatedAt: raw.updatedAt ? toMillis(raw.updatedAt) || raw.updatedAt : undefined,
            };
            const existing = mergedMap.get(snapDoc.id);
            const remoteTs = toMillis(remoteItem.updatedAt);
            const localTs = toMillis(existing?.updatedAt);
            if (!existing || remoteTs >= localTs) {
              mergedMap.set(snapDoc.id, { ...(existing || {}), ...remoteItem });
              changed = true;
            }
          });
          if (changed) {
            markCloudSyncedNow();
            notifyCollection(collectionName, Array.from(mergedMap.values()));
          }
        },
        (error) => {
          console.warn(`Firestore real-time sync (${collectionName}):`, error.message);
        }
      );
    } catch {
      // Ignore optional Firestore listener setup errors
    }
  }

  return () => {
    const activeSet = collectionListeners.get(collectionName);
    if (activeSet) {
      activeSet.delete(listener);
    }
    if (firestoreUnsub) {
      firestoreUnsub();
    }
  };
}

// ============================================================================
// CRUD & Atomic Operations (Server API + Optional Verified Firestore Mirror)
// ============================================================================

export function emitErpDataSavedEvent(collectionName: string, action: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('drc:data-saved', {
        detail: { collectionName, action, at: Date.now() },
      })
    );
  } catch {
    // Ignore CustomEvent constraints in restricted frames
  }
}

export async function upsertDocument(
  collectionName: string,
  id: string,
  rawPayload: Record<string, unknown>,
  isNew: boolean
) {
  const payload = normalizePersistedFyInPayload(rawPayload);
  const safeId = id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const now = Date.now();

  // Optimistically update local collection cache & IndexedDB so static/offline mode works immediately
  const currentList = ([...(collectionState.get(collectionName) || [])] as Array<
    Record<string, unknown> & { id: string }
  >);
  const idx = currentList.findIndex((item) => item.id === safeId);
  if (idx >= 0) {
    currentList[idx] = {
      ...currentList[idx],
      ...payload,
      id: safeId,
      updatedAt: now,
    };
  } else {
    currentList.push({
      ...payload,
      id: safeId,
      createdAt: isNew ? now : (payload.createdAt ?? now),
      updatedAt: now,
    });
  }
  notifyCollection(collectionName, currentList);

  // Indestructible local-first append-only IndexedDB journal & background Apps Script sync
  void appendImmutableJournalEntry({
    collectionName,
    docId: safeId,
    opType: 'upsert',
    payload,
  });
  void enqueueAppsScriptSync({
    action: 'upsert',
    collectionName,
    docId: safeId,
    payload,
  });

  try {
    const res = await fetch('/api/erp/upsert', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        collection: collectionName,
        id: safeId,
        payload,
        isNew,
      }),
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        id?: string;
        error?: string;
      };
      if (!res.ok && res.status === 400) {
        throw new Error(json.error || `Failed to save ${collectionName}/${safeId}`);
      }
      if (res.ok) {
        markCloudSyncedNow();
      } else {
        enqueueOfflineOp({
          opType: 'upsert',
          collectionName,
          docId: safeId,
          payload,
          isNew,
        });
      }
    } else if (!res.ok) {
      enqueueOfflineOp({
        opType: 'upsert',
        collectionName,
        docId: safeId,
        payload,
        isNew,
      });
    }
  } catch (err) {
    if (err instanceof Error && !/Failed to fetch|NetworkError|Load failed|fetch/i.test(err.message)) {
      throw err;
    }
    enqueueOfflineOp({
      opType: 'upsert',
      collectionName,
      docId: safeId,
      payload,
      isNew,
    });
  }

  // Optional Firestore mirror if user connected verified Google account
  const sanitizeFirestorePayload = (obj: Record<string, unknown>, stripTimestamps = false): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (stripTimestamps && (k === 'createdAt' || k === 'updatedAt')) continue;
      out[k] = v;
    }
    return out;
  };

  if (auth.currentUser?.emailVerified) {
    const ref = doc(db, collectionName, safeId);
    const cleanPayload = sanitizeFirestorePayload(payload, true);
    try {
      if (isNew) {
        await setDoc(ref, {
          ...cleanPayload,
          ownerUid: auth.currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          ...cleanPayload,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      try {
        handleFirestoreError(
          error,
          isNew ? OperationType.CREATE : OperationType.UPDATE,
          `${collectionName}/${safeId}`
        );
      } catch {
        // Keep primary ERP save intact
      }
    }
  }

  emitErpDataSavedEvent(collectionName, isNew ? 'create' : 'update');
  return safeId;
}

export async function bulkUpsertDocuments(
  collectionName: string,
  rawItems: Array<Record<string, unknown>>
): Promise<number> {
  const items = rawItems.map((r) => normalizePersistedFyInPayload(r));
  const now = Date.now();
  const currentList = ([...(collectionState.get(collectionName) || [])] as Array<
    Record<string, unknown> & { id: string }
  >);
  const map = new Map(currentList.map((d) => [d.id, d]));

  for (const row of items) {
    const rawId = String(row.id || `${collectionName.slice(0, 4)}_${now}_${Math.random().toString(36).slice(2, 7)}`);
    const safeId = rawId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
    const existing = map.get(safeId);
    map.set(safeId, {
      ...(existing || {}),
      ...row,
      id: safeId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }
  notifyCollection(collectionName, Array.from(map.values()));

  void appendImmutableJournalEntry({
    collectionName,
    docId: `bulk_${items.length}_${now}`,
    opType: 'bulk-upsert',
    payload: items,
    summary: `bulk-upsert:${collectionName}:${items.length}`,
  });
  void enqueueAppsScriptSync({
    action: 'bulk-upsert',
    collectionName,
    payload: items,
  });

  let apiSynced = false;
  try {
    const res = await fetch('/api/erp/bulk-upsert', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ collection: collectionName, items }),
    });
    if (res.ok) {
      apiSynced = true;
      markCloudSyncedNow();
    } else {
      enqueueOfflineOp({ opType: 'bulk-upsert', collectionName, items });
    }
  } catch {
    enqueueOfflineOp({ opType: 'bulk-upsert', collectionName, items });
  }

  // Real-time Firestore chunked writeBatch mirror when verified Google user is signed in
  if (auth.currentUser?.emailVerified && items.length > 0) {
    try {
      const CHUNK_SIZE = 300;
      for (let i = 0; i < items.length; i += CHUNK_SIZE) {
        const chunk = items.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const row of chunk) {
          const rawId = String(row.id || `${collectionName.slice(0, 4)}_${now}_${Math.random().toString(36).slice(2, 7)}`);
          const safeId = rawId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
          const ref = doc(db, collectionName, safeId);
          const cleanRow: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            if (v !== undefined && k !== 'createdAt' && k !== 'updatedAt') {
              cleanRow[k] = v;
            }
          }
          batch.set(
            ref,
            {
              ...cleanRow,
              id: safeId,
              ownerUid: auth.currentUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }
        await batch.commit();
      }
      markCloudSyncedNow();
    } catch {
      // Keep local + Express save intact even if Firestore batch hits rules/offline limit
    }
  }

  emitErpDataSavedEvent(collectionName, 'bulk-upsert');
  return apiSynced ? items.length : items.length;
}

export async function saveSettingsDocument(
  settingId: string,
  payload: Record<string, unknown>,
  exists: boolean
) {
  const safeId = settingId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const now = Date.now();
  const currentSettings = ([...(collectionState.get('settings') || [])] as Array<
    Record<string, unknown> & { id: string }
  >);
  const sIdx = currentSettings.findIndex((s) => s.id === safeId);
  if (sIdx >= 0) {
    currentSettings[sIdx] = { ...currentSettings[sIdx], ...payload, id: safeId, updatedAt: now };
  } else {
    currentSettings.push({ ...payload, id: safeId, updatedAt: now });
  }
  notifyCollection('settings', currentSettings);

  void appendImmutableJournalEntry({
    collectionName: 'settings',
    docId: safeId,
    opType: 'settings',
    payload,
  });
  void enqueueAppsScriptSync({
    action: 'settings',
    collectionName: 'settings',
    docId: safeId,
    payload,
  });

  try {
    const res = await fetch('/api/erp/settings', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ settingId: safeId, payload }),
    });
    if (res.ok) {
      markCloudSyncedNow();
    } else {
      enqueueOfflineOp({ opType: 'settings', collectionName: 'settings', docId: safeId, payload });
    }
  } catch {
    enqueueOfflineOp({ opType: 'settings', collectionName: 'settings', docId: safeId, payload });
  }

  if (auth.currentUser?.emailVerified) {
    const ref = doc(db, 'settings', safeId);
    const cleanPayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (v !== undefined && k !== 'updatedAt' && k !== 'createdAt') {
        cleanPayload[k] = v;
      }
    }
    try {
      if (!exists) {
        await setDoc(ref, {
          ...cleanPayload,
          ownerUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          ...cleanPayload,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Optional cloud mirror
    }
  }
  emitErpDataSavedEvent('settings', 'settings-save');
}

export async function removeDocument(collectionName: string, id: string) {
  const currentList = ([...(collectionState.get(collectionName) || [])] as Array<
    Record<string, unknown> & { id: string }
  >);
  notifyCollection(
    collectionName,
    currentList.filter((item) => item.id !== id)
  );

  try {
    const res = await fetch('/api/erp/delete', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ collection: collectionName, id }),
    });
    if (res.ok) {
      markCloudSyncedNow();
    } else {
      enqueueOfflineOp({ opType: 'delete', collectionName, docId: id });
    }
  } catch {
    enqueueOfflineOp({ opType: 'delete', collectionName, docId: id });
  }

  if (auth.currentUser?.emailVerified) {
    try {
      await deleteDoc(doc(db, collectionName, id));
    } catch {
      // Optional cloud mirror
    }
  }
  emitErpDataSavedEvent(collectionName, 'delete');
}

export async function bulkRemoveDocuments(
  collectionName: string,
  ids: string[]
): Promise<number> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const removeSet = new Set(uniqueIds);
  const currentList = ([...(collectionState.get(collectionName) || [])] as Array<
    Record<string, unknown> & { id: string }
  >);
  notifyCollection(
    collectionName,
    currentList.filter((item) => !removeSet.has(item.id))
  );

  // Sync deletes to local SQLite/Express backend in small chunks
  const API_CHUNK = 12;
  for (let i = 0; i < uniqueIds.length; i += API_CHUNK) {
    const chunk = uniqueIds.slice(i, i + API_CHUNK);
    await Promise.all(
      chunk.map(async (id) => {
        try {
          const res = await fetch('/api/erp/delete', {
            method: 'POST',
            credentials: 'same-origin',
            headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ collection: collectionName, id }),
          });
          if (!res.ok) {
            enqueueOfflineOp({ opType: 'delete', collectionName, docId: id });
          } else {
            markCloudSyncedNow();
          }
        } catch {
          enqueueOfflineOp({ opType: 'delete', collectionName, docId: id });
        }
      })
    );
  }

  // Real-time Firestore chunked batch delete when verified Google user is signed in
  if (auth.currentUser?.emailVerified) {
    try {
      const CHUNK_SIZE = 300;
      for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const id of chunk) {
          batch.delete(doc(db, collectionName, id));
        }
        await batch.commit();
      }
      markCloudSyncedNow();
    } catch {
      // Keep local + Express delete intact even if Firestore batch hits offline/rules limit
    }
  }

  emitErpDataSavedEvent(collectionName, 'bulk-delete');
  return uniqueIds.length;
}

/**
 * Atomic server-side serial counter for collision-free numbering across 50+ concurrent operators.
 */
export async function reserveNextSerialNumber(rawParams: {
  type: CounterSerialType;
  fy: string;
  branchCode: string;
  staffCode: string;
  ownerUid: string;
}): Promise<{ formattedNo: string; seq: number }> {
  const effectiveFy = isAllFinancialYears(rawParams.fy)
    ? getDynamicFinancialYear()
    : normalizeFyLabel(rawParams.fy);
  const params = { ...rawParams, fy: effectiveFy };
  try {
    const res = await fetch('/api/erp/counter/next', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });

    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        formattedNo?: string;
        seq?: number;
      };
      if (json.formattedNo) {
        return { formattedNo: json.formattedNo, seq: json.seq || 1 };
      }
    }
  } catch {
    // Fall through to local counter fallback when offline/static
  }

  const counterKey = `drc_local_counter_${params.type}_${params.fy}`;
  let nextSeq = 1;
  try {
    nextSeq = (Number(localStorage.getItem(counterKey) || '0') || 0) + 1;
    localStorage.setItem(counterKey, String(nextSeq));
  } catch {
    nextSeq = Math.floor(Math.random() * 900) + 1;
  }
  const shortMatch = params.fy.match(/(\d{2})\s*[-–]\s*(\d{2})$/);
  const fyShort = shortMatch ? `${shortMatch[1]}-${shortMatch[2]}` : '26-27';
  const branchTag = (params.branchCode || 'KOL').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'KOL';
  const formattedNo =
    params.type === 'cn'
      ? `${branchTag}-${146 + nextSeq}/${fyShort}`
      : params.type === 'invoice'
      ? `${branchTag}/${104 + nextSeq}/${fyShort}`
      : params.type === 'quotation'
      ? `QTN/${fyShort.slice(0, 2)}/${String(18 + nextSeq).padStart(3, '0')}`
      : `TRN${String(5 + nextSeq).padStart(3, '0')}`;
  return { formattedNo, seq: nextSeq };
}

export async function upsertStaffPresence(params: {
  ownerUid: string;
  staffCode: string;
  displayName: string;
  role: string;
  branchCode: string;
  activeModule: string;
  deviceType: string;
  status: 'online' | 'offline';
}): Promise<void> {
  try {
    await fetch('/api/erp/presence', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
  } catch {
    // Presence heartbeat failures shouldn't interrupt workflow
  }
}

export async function logBranchActivity(params: {
  action: string;
  module: string;
  docRefCode?: string;
  summary: string;
  staffCode: string;
  staffName?: string;
  branchCode: string;
  ownerUid: string;
}): Promise<void> {
  try {
    await fetch('/api/erp/activity', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
  } catch {
    // Non-blocking activity log
  }
}

export async function seedSampleDataset(ownerUid: string): Promise<void> {
  const res = await fetch('/api/erp/seed', {
    method: 'POST',
    credentials: 'same-origin',
    headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ownerUid }),
  });

  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || 'Failed to load sample DRC dataset.');
  }
}

export async function restoreErpBackupBundle(payload: Record<string, unknown>): Promise<void> {
  const collectionMapping: Array<[string, string[]]> = [
    ['parties', ['parties']],
    ['vehicles', ['vehicles']],
    ['drivers', ['drivers']],
    ['consignments', ['consignments']],
    ['invoices', ['invoices']],
    ['quotations', ['quotations']],
    ['lorry_hires', ['lorryHires', 'lorry_hires']],
    ['transactions', ['transactions']],
    ['declarations', ['declarations']],
    ['trip_expenses', ['tripExpenses', 'trip_expenses']],
    ['bank_receipts', ['bankReceipts', 'bank_receipts']],
    ['staff_commissions', ['staffCommissions', 'staff_commissions']],
    ['staff_accounts', ['staffAccounts', 'staff_accounts']],
    ['counters', ['counters']],
    ['logistics_parties', ['logistics_parties', 'logisticsParties']],
    ['logistics_vehicles', ['logistics_vehicles', 'logisticsVehicles']],
    ['logistics_drivers', ['logistics_drivers', 'logisticsDrivers']],
    ['logistics_dockets', ['logistics_dockets', 'logisticsDockets']],
    ['logistics_manifests', ['logistics_manifests', 'logisticsManifests']],
    ['logistics_invoices', ['logistics_invoices', 'logisticsInvoices']],
    ['logistics_ledgers', ['logistics_ledgers', 'logisticsLedgers']],
  ];

  // Always hydrate local cache + IndexedDB + Firestore mirror even when static Vercel has no Express backend
  const normalizedServerPayload: Record<string, unknown> = { ...payload };
  for (const [targetCol, candidateKeys] of collectionMapping) {
    for (const key of candidateKeys) {
      const arr = payload[key];
      if (Array.isArray(arr) && arr.length > 0) {
        normalizedServerPayload[targetCol] = arr;
        await bulkUpsertDocuments(targetCol, arr as Array<Record<string, unknown>>);
        break;
      }
    }
  }

  if (payload.company && typeof payload.company === 'object') {
    await saveSettingsDocument('company', payload.company as Record<string, unknown>, true);
  }

  try {
    const res = await fetch('/api/erp/restore', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(normalizedServerPayload),
    });
    if (res.ok) {
      markCloudSyncedNow();
    }
  } catch {
    // Static deployment (e.g. Vercel) relies on bulkUpsertDocuments + IndexedDB + Firestore above
  }
  emitErpDataSavedEvent('restore', 'restore-erp-bundle');
}

export async function restoreLogisticsBackupBundle(payload: Record<string, unknown>): Promise<void> {
  const mapping: Array<[string, string[]]> = [
    ['logistics_parties', ['logistics_parties', 'logisticsParties']],
    ['logistics_vehicles', ['logistics_vehicles', 'logisticsVehicles']],
    ['logistics_drivers', ['logistics_drivers', 'logisticsDrivers']],
    ['logistics_dockets', ['logistics_dockets', 'logisticsDockets']],
    ['logistics_manifests', ['logistics_manifests', 'logisticsManifests']],
    ['logistics_invoices', ['logistics_invoices', 'logisticsInvoices']],
    ['logistics_ledgers', ['logistics_ledgers', 'logisticsLedgers']],
  ];

  const normalizedPayload: Record<string, unknown[]> = {};
  for (const [targetCol, candidateKeys] of mapping) {
    for (const key of candidateKeys) {
      const arr = payload[key];
      if (Array.isArray(arr) && arr.length > 0) {
        normalizedPayload[targetCol] = arr;
        await bulkUpsertDocuments(targetCol, arr as Array<Record<string, unknown>>);
        break;
      }
    }
  }

  try {
    const res = await fetch('/api/erp/restore', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(normalizedPayload),
    });
    if (res.ok) {
      markCloudSyncedNow();
    }
  } catch {
    // Static deployment relies on IndexedDB + Firestore above
  }
  emitErpDataSavedEvent('restore', 'restore-logistics-bundle');
}

export function getCollectionSnapshot<T = Record<string, unknown>>(collectionName: string): T[] {
  loadOfflineCache();
  return [...((collectionState.get(collectionName) as T[] | undefined) || [])];
}

export const WIPEABLE_ERP_COLLECTIONS = [
  'parties',
  'vehicles',
  'drivers',
  'consignments',
  'invoices',
  'quotations',
  'lorry_hires',
  'staff_commissions',
  'bank_receipts',
  'transactions',
  'declarations',
  'trip_expenses',
  'counters',
  'activity_logs',
  'logistics_parties',
  'logistics_vehicles',
  'logistics_drivers',
  'logistics_dockets',
  'logistics_manifests',
  'logistics_invoices',
  'logistics_ledgers',
] as const;

export const MASTER_SYSTEM_ENABLED_KEY = 'drc_master_system_enabled_v1';

export function getMasterSystemEnabled(): boolean {
  try {
    const raw = localStorage.getItem(MASTER_SYSTEM_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage access errors
  }
  return true;
}

export function setMasterSystemEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(MASTER_SYSTEM_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export interface CleanSlateOptions {
  session: CustomAuthSession | null;
  adminPassword: string;
  selectedCollections?: string[];
  wipeIdbRawDbf?: boolean;
  wipeLocalStorageCaches?: boolean;
  wipeCacheStorage?: boolean;
  wipeFirestore?: boolean;
}

/**
 * Password-protected Deep Storage Wipe & Selective Delete:
 * Wipes selected or all historical/dummy transactional & master tables across Express backend,
 * IndexedDB, localStorage, CacheStorage, sync queues, and Firestore mirror while preserving
 * Master Admin credentials, Staff accounts, and Company configuration.
 */
export async function clearAllErpDataCleanSlate(
  params: CleanSlateOptions
): Promise<{ wipedDocs: number; wipedCollections: number; clearedCaches: number }> {
  const {
    session,
    adminPassword,
    selectedCollections,
    wipeIdbRawDbf = true,
    wipeLocalStorageCaches = true,
    wipeCacheStorage = true,
    wipeFirestore = true,
  } = params;
  const pwd = String(adminPassword || '').trim();
  if (!session || !session.isMasterAdmin) {
    throw new Error('Only Master Admin can perform a Clean Slate data reset.');
  }
  if (!pwd) {
    throw new Error('Please enter your Master Admin password to proceed.');
  }

  const targetCollections =
    Array.isArray(selectedCollections)
      ? WIPEABLE_ERP_COLLECTIONS.filter((c) => selectedCollections.includes(c))
      : [...WIPEABLE_ERP_COLLECTIONS];

  let serverVerified = false;
  let totalCleared = 0;

  // 1) Try backend /api/erp/wipe when Express server is running (only if collections selected or auth verify)
  try {
    const res = await fetch('/api/erp/wipe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        adminPassword: pwd,
        collections: targetCollections,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        erpAuth?: boolean;
        clearedDocs?: number;
        error?: string;
      };
      if (json.erpAuth === true || res.status === 401 || res.status === 403) {
        throw new Error(json.error || 'Incorrect Master Admin password.');
      }
      if (res.ok && json.ok) {
        serverVerified = true;
        totalCleared += Number(json.clearedDocs || 0);
      }
    }
  } catch (err) {
    if (
      err instanceof Error &&
      !/Failed to fetch|NetworkError|Load failed|fetch|JSON|Unexpected token|aborted/i.test(err.message)
    ) {
      throw err;
    }
  }

  if (!serverVerified && !verifySessionPasswordInstant(session, null, pwd)) {
    throw new Error('Incorrect Master Admin password.');
  }

  // 2) Clear selected wipeable in-memory, localStorage cache, and IndexedDB collections
  for (const col of targetCollections) {
    const existing = collectionState.get(col) || [];
    if (!serverVerified) {
      totalCleared += existing.length;
    }
    notifyCollection(col, []);
  }

  // 3) Clear Raw DBF archive & Indestructible journal/queues + Offline sync queue
  if (wipeIdbRawDbf) {
    await deleteIdbObject('drc_raw_dbf_archive_v1').catch(() => {});
    await wipeIndestructibleJournalAndQueue().catch(() => {});
    clearOfflineSyncQueue();
  }

  // 4) Clear CacheStorage (PWA offline asset/data caches)
  let clearedCaches = 0;
  if (wipeCacheStorage && typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cacheNames = await window.caches.keys();
      for (const name of cacheNames) {
        const deleted = await window.caches.delete(name);
        if (deleted) clearedCaches += 1;
      }
    } catch {
      // Ignore CacheStorage errors on unsupported contexts
    }
  }

  // 5) Clear counters, drafts, migration flags & DBF verification caches in localStorage (preserve Admin auth & kill-switch)
  if (wipeLocalStorageCaches) {
    const preservedKeys = new Set<string>([
      SESSION_STORAGE_KEY,
      LOCAL_ADMIN_V2_KEY,
      'drc_admin_pin_v1',
      'drc_erp_custom_session_v1',
      'drc_master_admin_pin_v1',
      MASTER_SYSTEM_ENABLED_KEY,
      'drc_trusted_devices_v1',
      'drc_connected_gmail_v1',
      'drc_voice_pilot_enabled_v1',
      'drc_voice_pilot_lang_v1',
    ]);
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (!k || preservedKeys.has(k)) continue;
        if (
          k.startsWith('drc_local_counter_') ||
          k === 'drc_bilty_unsaved_tabs_v1' ||
          k === 'drc_last_dbf_verify_v1' ||
          k.startsWith('drc_legacy_migration_') ||
          k.startsWith('drc_part1_dbf_autosort_') ||
          k.startsWith('drc_cache_') ||
          k.startsWith('drc_sealed_backup_') ||
          k.startsWith('drc_ai_doctor_') ||
          k === 'drc_formula_health_v1' ||
          k === 'drc_last_drive_cleanup_day' ||
          k === 'drc_last_90day_fix_at' ||
          (targetCollections.length === WIPEABLE_ERP_COLLECTIONS.length && k.startsWith('drc_col_'))
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignore storage quota / security restriction
    }
  }

  // 6) Optional Firestore mirror cleanup if verified Google account is signed in
  if (wipeFirestore && auth.currentUser?.emailVerified) {
    const uid = auth.currentUser.uid;
    const isMasterEmail = auth.currentUser.email === MASTER_ADMIN_EMAIL;
    for (const col of targetCollections) {
      try {
        const colRef = collection(db, col);
        const q = isMasterEmail ? query(colRef) : query(colRef, where('ownerUid', '==', uid));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const docs = snap.docs;
          for (let i = 0; i < docs.length; i += 300) {
            const batch = writeBatch(db);
            for (const d of docs.slice(i, i + 300)) {
              batch.delete(d.ref);
            }
            await batch.commit();
          }
        }
      } catch {
        // Keep clean slate resilient even if offline or restricted on a collection
      }
    }
  }

  emitErpDataSavedEvent('wipe', 'clean-slate-reset');
  return {
    wipedDocs: totalCleared,
    wipedCollections: targetCollections.length,
    clearedCaches,
  };
}



