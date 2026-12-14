import express, { type Request, type Response } from 'express';
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const execFileAsync = promisify(execFile);

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '25mb' }));

// ============================================================================
// Shared Persistent Multi-Branch ERP Store (Atomic JSON + Real-Time SSE Sync)
// Supports Master Admin (admin / admin123) + 50+ Concurrent Branch Staff IDs
// ============================================================================

const DATA_DIR = path.resolve(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'drc-erp-db.json');

type CollectionKey =
  | 'parties'
  | 'vehicles'
  | 'drivers'
  | 'consignments'
  | 'invoices'
  | 'quotations'
  | 'lorry_hires'
  | 'staff_commissions'
  | 'bank_receipts'
  | 'transactions'
  | 'declarations'
  | 'trip_expenses'
  | 'staff_accounts'
  | 'presence'
  | 'activity_logs'
  | 'settings'
  | 'counters'
  | 'logistics_parties'
  | 'logistics_vehicles'
  | 'logistics_drivers'
  | 'logistics_dockets'
  | 'logistics_manifests'
  | 'logistics_invoices'
  | 'logistics_ledgers';

const VALID_COLLECTIONS = new Set<CollectionKey>([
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
  'staff_accounts',
  'presence',
  'activity_logs',
  'settings',
  'counters',
  'logistics_parties',
  'logistics_vehicles',
  'logistics_drivers',
  'logistics_dockets',
  'logistics_manifests',
  'logistics_invoices',
  'logistics_ledgers',
]);

interface ErpDoc {
  id: string;
  [key: string]: unknown;
}

interface AdminCredentials {
  userId: string;
  password: string;
}

interface ErpDbSchema {
  version: number;
  adminCredentials: AdminCredentials;
  parties: ErpDoc[];
  vehicles: ErpDoc[];
  drivers: ErpDoc[];
  consignments: ErpDoc[];
  invoices: ErpDoc[];
  quotations: ErpDoc[];
  lorry_hires: ErpDoc[];
  staff_commissions: ErpDoc[];
  bank_receipts: ErpDoc[];
  transactions: ErpDoc[];
  declarations: ErpDoc[];
  trip_expenses: ErpDoc[];
  staff_accounts: ErpDoc[];
  presence: ErpDoc[];
  activity_logs: ErpDoc[];
  settings: ErpDoc[];
  counters: ErpDoc[];
  logistics_parties: ErpDoc[];
  logistics_vehicles: ErpDoc[];
  logistics_drivers: ErpDoc[];
  logistics_dockets: ErpDoc[];
  logistics_manifests: ErpDoc[];
  logistics_invoices: ErpDoc[];
  logistics_ledgers: ErpDoc[];
}

const APP_VERSION = '2.0.0';
const SERVER_BOOT_ISO = new Date().toISOString();

const DEFAULT_COMPANY_SETTINGS_SERVER = {
  id: 'company',
  companyName: 'DOLPHIN ROAD CARRIER',
  tagline: 'Fast • Safe • Reliable',
  address: '30/1/29, Nobin Chandra Das Road, Nawapara, Kolkata - 700090',
  pan: 'DOTPS3540M',
  gstin: '19DOTPS3540M1ZZ',
  msme: 'UDYAM-WB-14-0024412',
  hsn: '996791',
  phones: '9062167077, 9674115666',
  email: 'drc.kolkata1@gmail.com',
  bankName: 'PUNJAB NATIONAL BANK',
  bankBranch: 'JORASANKO, KOLKATA',
  accountNo: '0672050014252',
  ifsc: 'PUNB0008020',
  swift: 'PUNBINBBXXX',
  currentFy: 'FY 2026-27',
  availableFys: ['FY 2025-26', 'FY 2026-27', 'FY 2027-28'],
  fyOpeningBalances: {},
  autoLockMinutes: 5,
  lockSourceInspection: true,
  ownerUid: 'drc_master_workspace',
};

const DEFAULT_STAFF_SEED: ErpDoc[] = [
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

function createEmptyDb(): ErpDbSchema {
  const now = Date.now();
  return {
    version: 1,
    adminCredentials: {
      userId: 'admin',
      password: 'admin123',
    },
    parties: [],
    vehicles: [],
    drivers: [],
    consignments: [],
    invoices: [],
    quotations: [],
    lorry_hires: [],
    staff_commissions: [],
    bank_receipts: [],
    transactions: [],
    declarations: [],
    trip_expenses: [],
    staff_accounts: DEFAULT_STAFF_SEED.map((s) => ({
      ...s,
      createdAt: now,
      updatedAt: now,
    })),
    presence: [],
    activity_logs: [],
    settings: [{ ...DEFAULT_COMPANY_SETTINGS_SERVER, updatedAt: now }],
    counters: [],
    logistics_parties: [],
    logistics_vehicles: [],
    logistics_drivers: [],
    logistics_dockets: [],
    logistics_manifests: [],
    logistics_invoices: [],
    logistics_ledgers: [],
  };
}

let erpDb: ErpDbSchema = createEmptyDb();
let persistChain: Promise<void> = Promise.resolve();
let mutationQueue: Promise<unknown> = Promise.resolve();
const sseClients = new Map<Response, boolean>();

function hashPasswordScrypt(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function constantTimeShaEqual(aStr: string, bStr: string): boolean {
  const da = crypto.createHash('sha256').update(aStr, 'utf8').digest();
  const db = crypto.createHash('sha256').update(bStr, 'utf8').digest();
  return crypto.timingSafeEqual(da, db);
}

function verifyStoredSecret(candidate: string, stored: string): boolean {
  const cleanCandidate = String(candidate || '');
  const cleanStored = String(stored || '');
  if (!cleanCandidate || !cleanStored) return false;
  if (cleanStored.startsWith('scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex) return false;
    try {
      const expectedBuf = Buffer.from(hashHex, 'hex');
      const actualBuf = crypto.scryptSync(cleanCandidate, salt, expectedBuf.length);
      return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
    } catch {
      return false;
    }
  }
  return constantTimeShaEqual(cleanCandidate, cleanStored);
}

function sanitizeDocForRole(col: CollectionKey, docItem: ErpDoc, isMasterAdmin: boolean): ErpDoc {
  if (isMasterAdmin) return docItem;
  if (col === 'staff_accounts') {
    const { pinHash: _redactedPin, ...rest } = docItem;
    return { ...rest, pinHash: '' };
  }
  if (col === 'settings') {
    const next: ErpDoc = { ...docItem };
    if (next.whatsappCloud && typeof next.whatsappCloud === 'object') {
      const wc = { ...(next.whatsappCloud as Record<string, unknown>) };
      if ('accessToken' in wc) wc.accessToken = '';
      next.whatsappCloud = wc;
    }
    if (next.bankApiConfig && typeof next.bankApiConfig === 'object') {
      const bc = { ...(next.bankApiConfig as Record<string, unknown>) };
      if ('apiKey' in bc) bc.apiKey = '';
      if ('clientSecret' in bc) bc.clientSecret = '';
      if ('password' in bc) bc.password = '';
      next.bankApiConfig = bc;
    }
    return next;
  }
  return docItem;
}

function getPublicErpState(isMasterAdmin = false): Omit<ErpDbSchema, 'adminCredentials'> {
  const { adminCredentials: _secret, ...rest } = erpDb;
  if (isMasterAdmin) {
    return rest;
  }
  return {
    ...rest,
    staff_accounts: rest.staff_accounts.map((docItem) => sanitizeDocForRole('staff_accounts', docItem, false)),
    settings: rest.settings.map((docItem) => sanitizeDocForRole('settings', docItem, false)),
  };
}

function loadDbFromDisk(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DB_FILE)) {
      erpDb = createEmptyDb();
      erpDb.adminCredentials.password = hashPasswordScrypt(erpDb.adminCredentials.password);
      fs.writeFileSync(DB_FILE, JSON.stringify(erpDb, null, 2), 'utf8');
      return;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ErpDbSchema>;
    const base = createEmptyDb();
    let migratedAdminHash = false;
    if (
      parsed.adminCredentials &&
      typeof parsed.adminCredentials.userId === 'string' &&
      parsed.adminCredentials.userId.trim() &&
      typeof parsed.adminCredentials.password === 'string' &&
      parsed.adminCredentials.password.trim()
    ) {
      const storedPwd = parsed.adminCredentials.password;
      const hashedPwd = storedPwd.startsWith('scrypt$')
        ? storedPwd
        : ((migratedAdminHash = true), hashPasswordScrypt(storedPwd));
      base.adminCredentials = {
        userId: parsed.adminCredentials.userId.trim(),
        password: hashedPwd,
      };
    } else {
      base.adminCredentials.password = hashPasswordScrypt(base.adminCredentials.password);
    }
    for (const key of VALID_COLLECTIONS) {
      if (Array.isArray(parsed[key])) {
        base[key] = parsed[key] as ErpDoc[];
      }
    }
    if (base.settings.length === 0) {
      base.settings = [{ ...DEFAULT_COMPANY_SETTINGS_SERVER, updatedAt: Date.now() }];
    }
    if (base.staff_accounts.length === 0) {
      const now = Date.now();
      base.staff_accounts = DEFAULT_STAFF_SEED.map((s) => ({
        ...s,
        createdAt: now,
        updatedAt: now,
      }));
    }
    erpDb = base;
    if (migratedAdminHash) {
      fs.writeFileSync(DB_FILE, JSON.stringify(erpDb, null, 2), 'utf8');
    }
  } catch (err) {
    console.error('Failed to load ERP DB from disk, starting with fresh defaults:', err);
    erpDb = createEmptyDb();
    erpDb.adminCredentials.password = hashPasswordScrypt(erpDb.adminCredentials.password);
  }
}

loadDbFromDisk();

function queueDiskPersist(): Promise<void> {
  const snapshot = JSON.stringify(erpDb);
  persistChain = persistChain
    .then(async () => {
      if (!fs.existsSync(DATA_DIR)) {
        await fsp.mkdir(DATA_DIR, { recursive: true });
      }
      const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
      await fsp.writeFile(tmpFile, snapshot, 'utf8');
      await fsp.rename(tmpFile, DB_FILE);
    })
    .catch((err) => {
      console.error('ERP DB persist warning:', err);
    });
  return persistChain;
}

function runAtomicMutation<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = mutationQueue.then(fn, fn);
  mutationQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function broadcastEvent(buildPayload: (isMasterAdmin: boolean) => unknown): void {
  let adminStr: string | null = null;
  let staffStr: string | null = null;
  for (const [client, isAdmin] of sseClients.entries()) {
    try {
      const payloadStr = isAdmin
        ? (adminStr ??= `data: ${JSON.stringify(buildPayload(true))}\n\n`)
        : (staffStr ??= `data: ${JSON.stringify(buildPayload(false))}\n\n`);
      client.write(payloadStr);
    } catch {
      sseClients.delete(client);
    }
  }
}

function broadcastCollections(collections: CollectionKey[]): void {
  for (const col of collections) {
    broadcastEvent((isAdmin) => ({
      type: 'collection',
      collection: col,
      items: erpDb[col].map((d) => sanitizeDocForRole(col, d, isAdmin)),
    }));
  }
}

function makeDocId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function todayIsoServer(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatFyShortServer(fy: string): string {
  const parts = fy.split('-').map((p) => p.trim());
  if (parts.length === 2 && parts[0].length >= 4 && parts[1].length >= 2) {
    return `${parts[0].slice(-2)}-${parts[1].slice(-2)}`;
  }
  return '26-27';
}

function branchShortPrefixServer(branchCode: string): string {
  const clean = (branchCode || 'KOL-HQ').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean || clean === 'ALL' || clean.startsWith('KOL')) return 'KOL';
  return clean.slice(0, 3);
}

function sanitizeSafeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
}

function getCollectionSafe(name: unknown): CollectionKey | null {
  if (typeof name !== 'string') return null;
  return VALID_COLLECTIONS.has(name as CollectionKey) ? (name as CollectionKey) : null;
}

// ============================================================================
// ERP API Routes (Auth, Sync, Atomic Counters, Presence, Seed, Restore)
// ============================================================================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'dolphin-road-carriers-erp' });
});

app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  let buildTime = process.env.NODE_ENV === 'production' ? SERVER_BOOT_ISO : 'dev';
  let version = APP_VERSION;
  if (process.env.NODE_ENV === 'production') {
    try {
      const versionJsonPath = path.resolve(__dirname, 'dist', 'version.json');
      if (fs.existsSync(versionJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(versionJsonPath, 'utf8')) as {
          version?: string;
          buildTime?: string;
        };
        if (parsed.buildTime) buildTime = parsed.buildTime;
        if (parsed.version) version = parsed.version;
      }
    } catch {
      // Fallback to server boot timestamp
    }
  }
  res.json({
    ok: true,
    version,
    buildTime,
    serverBootAt: SERVER_BOOT_ISO,
  });
});

const ERP_SESSION_COOKIE_NAME = 'drc_erp_session';

interface ErpAuthContext {
  uid: string;
  role: string;
  isMasterAdmin: boolean;
  staffCode?: string;
  branchCode: string;
}

function parseCookies(req: Request): Record<string, string> {
  const raw = String(req.headers.cookie || '');
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function issueErpSessionToken(ctx: ErpAuthContext): string {
  const payload = Buffer.from(
    JSON.stringify({
      uid: ctx.uid,
      role: ctx.isMasterAdmin ? 'master_admin' : ctx.role,
      isMasterAdmin: ctx.isMasterAdmin,
      staffCode: ctx.staffCode || ctx.uid,
      branchCode: ctx.branchCode || 'ALL',
      iat: Date.now(),
      exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', serverAiConfig.signingSecret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyErpSessionToken(token: string | undefined): ErpAuthContext | null {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.', 2);
  if (!payload || !sig) return null;
  try {
    const expectedSig = crypto
      .createHmac('sha256', serverAiConfig.signingSecret)
      .update(payload)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      role?: string;
      isMasterAdmin?: boolean;
      staffCode?: string;
      branchCode?: string;
      exp?: number;
    };
    if (typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) return null;
    const isAdmin = decoded.isMasterAdmin === true || decoded.role === 'master_admin';
    return {
      uid: String(decoded.uid || 'operator'),
      role: String(decoded.role || (isAdmin ? 'Admin' : 'Staff')),
      isMasterAdmin: isAdmin,
      staffCode: decoded.staffCode ? String(decoded.staffCode) : undefined,
      branchCode: String(decoded.branchCode || 'ALL'),
    };
  } catch {
    return null;
  }
}

function setErpSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${ERP_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=2592000',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearErpSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${ERP_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function resolveErpAuth(req: Request): ErpAuthContext | null {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearerCtx = verifyErpSessionToken(authHeader.slice(7).trim());
    if (bearerCtx) return bearerCtx;
  }
  const cookies = parseCookies(req);
  if (cookies[ERP_SESSION_COOKIE_NAME]) {
    return verifyErpSessionToken(cookies[ERP_SESSION_COOKIE_NAME]);
  }
  return null;
}

function requireErpAuth(req: Request, res: Response): ErpAuthContext | null {
  const ctx = resolveErpAuth(req);
  if (!ctx) {
    res.status(401).json({ erpAuth: true, error: 'Authentication required. Please sign in.' });
    return null;
  }
  return ctx;
}

function requireMasterAdmin(req: Request, res: Response): ErpAuthContext | null {
  const ctx = requireErpAuth(req, res);
  if (!ctx) return null;
  if (!ctx.isMasterAdmin) {
    res.status(403).json({ erpAuth: true, error: 'Master Admin authorization required for this action.' });
    return null;
  }
  return ctx;
}

app.get('/api/erp/auth/config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { userId, password } = erpDb.adminCredentials;
  const isDefaultAdmin = userId.toLowerCase() === 'admin' && verifyStoredSecret('admin123', password);
  res.json({
    ok: true,
    isDefaultAdmin,
    adminUserIdHint: userId,
  });
});

app.post('/api/erp/auth/logout', (req, res) => {
  clearErpSessionCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/erp/auth/login', (req, res) => {
  const { userId, password } = (req.body || {}) as { userId?: string; password?: string };
  const cleanUserId = String(userId || '').trim();
  const cleanPassword = String(password || '').trim();

  if (!cleanUserId || !cleanPassword) {
    res.status(400).json({ erpAuth: true, error: 'Please enter both User ID and Password.' });
    return;
  }

  // Master Admin Credentials (default: admin / admin123; customizable in Settings)
  const adminCreds = erpDb.adminCredentials;
  if (cleanUserId.toLowerCase() === adminCreds.userId.toLowerCase()) {
    if (!verifyStoredSecret(cleanPassword, adminCreds.password)) {
      res.status(401).json({
        erpAuth: true,
        error: verifyStoredSecret('admin123', adminCreds.password)
          ? 'Invalid password for Master Admin (default: admin123).'
          : 'Invalid password for Master Admin.',
      });
      return;
    }
    const adminToken = issueAdminToken(adminCreds.userId);
    setErpSessionCookie(req, res, adminToken);
    res.json({
      ok: true,
      erpAuth: true,
      session: {
        userId: adminCreds.userId,
        displayName: 'Master Admin',
        role: 'Admin',
        isMasterAdmin: true,
        branchCode: 'ALL',
        workspaceUid: 'drc_master_workspace',
        staffAccount: null,
        loggedInAt: Date.now(),
        adminToken,
        sessionToken: adminToken,
      },
    });
    return;
  }

  // Staff User ID & Password Match (50+ Branch Logins created in Settings)
  const matchedStaff = erpDb.staff_accounts.find(
    (s) => String(s.staffCode || '').trim().toLowerCase() === cleanUserId.toLowerCase()
  );

  if (!matchedStaff) {
    res.status(401).json({
      erpAuth: true,
      error: `User ID "${cleanUserId}" not found. Check Settings or contact Admin.`,
    });
    return;
  }

  if (matchedStaff.active === false) {
    res.status(403).json({
      erpAuth: true,
      error: `User ID "${matchedStaff.staffCode}" is currently disabled.`,
    });
    return;
  }

  if (!verifyStoredSecret(cleanPassword, String(matchedStaff.pinHash || ''))) {
    res.status(401).json({
      erpAuth: true,
      error: 'Incorrect password for this Staff User ID.',
    });
    return;
  }

  const isStaffAdmin = matchedStaff.role === 'Admin';
  const staffToken = issueErpSessionToken({
    uid: String(matchedStaff.staffCode),
    role: String(matchedStaff.role || 'Staff'),
    isMasterAdmin: isStaffAdmin,
    staffCode: String(matchedStaff.staffCode),
    branchCode: String(matchedStaff.branchCode || 'ALL'),
  });
  setErpSessionCookie(req, res, staffToken);

  const safeStaff = sanitizeDocForRole('staff_accounts', matchedStaff, false);

  res.json({
    ok: true,
    erpAuth: true,
    session: {
      userId: String(matchedStaff.staffCode),
      displayName: String(matchedStaff.displayName || matchedStaff.staffCode),
      role: String(matchedStaff.role || 'Staff'),
      isMasterAdmin: isStaffAdmin,
      branchCode: String(matchedStaff.branchCode || 'ALL'),
      workspaceUid: 'drc_master_workspace',
      staffAccount: safeStaff,
      loggedInAt: Date.now(),
      sessionToken: staffToken,
      ...(isStaffAdmin ? { adminToken: staffToken } : {}),
    },
  });
});

app.post('/api/erp/auth/reset-admin-default', async (req, res) => {
  const isDefaultAlready =
    erpDb.adminCredentials.userId.toLowerCase() === 'admin' &&
    verifyStoredSecret('admin123', erpDb.adminCredentials.password);
  const authCtx = resolveErpAuth(req);

  if (authCtx && !authCtx.isMasterAdmin) {
    res.status(403).json({
      erpAuth: true,
      error: 'Master Admin authorization required to reset Admin credentials.',
    });
    return;
  }

  if (!isDefaultAlready && !(authCtx && authCtx.isMasterAdmin)) {
    res.status(403).json({
      erpAuth: true,
      error:
        'Custom Master Admin password is active. Sign in as Master Admin to reset credentials, or remove adminCredentials on host storage.',
    });
    return;
  }

  const session = await runAtomicMutation(async () => {
    erpDb.adminCredentials = {
      userId: 'admin',
      password: hashPasswordScrypt('admin123'),
    };
    await queueDiskPersist();
    const token = issueAdminToken('admin');
    return {
      userId: 'admin',
      displayName: 'Master Admin',
      role: 'Admin',
      isMasterAdmin: true,
      branchCode: 'ALL',
      workspaceUid: 'drc_master_workspace',
      staffAccount: null,
      loggedInAt: Date.now(),
      adminToken: token,
      sessionToken: token,
    };
  });

  setErpSessionCookie(req, res, session.adminToken);
  res.json({ ok: true, erpAuth: true, session });
});

app.post('/api/erp/auth/update-admin', async (req, res) => {
  const authCtx = requireMasterAdmin(req, res);
  if (!authCtx) return;

  const { currentPassword, newUserId, newPassword } = (req.body || {}) as {
    currentPassword?: string;
    newUserId?: string;
    newPassword?: string;
  };

  const currPwd = String(currentPassword || '').trim();
  const nextUid = String(newUserId || '').trim();
  const nextPwd = String(newPassword || '').trim();

  if (!currPwd || !nextUid || !nextPwd) {
    res.status(400).json({ error: 'Enter Current Password, New Admin User ID, and New Password.' });
    return;
  }

  if (nextUid.length < 3 || /\s/.test(nextUid)) {
    res.status(400).json({ error: 'Admin User ID must be at least 3 characters with no spaces.' });
    return;
  }

  if (nextPwd.length < 4) {
    res.status(400).json({ error: 'New Admin Password must be at least 4 characters.' });
    return;
  }

  try {
    const updatedSession = await runAtomicMutation(async () => {
      if (!verifyStoredSecret(currPwd, erpDb.adminCredentials.password)) {
        throw new Error('Current Master Admin password is incorrect.');
      }

      const collidesWithStaff = erpDb.staff_accounts.some(
        (s) => String(s.staffCode || '').trim().toLowerCase() === nextUid.toLowerCase()
      );
      if (collidesWithStaff) {
        throw new Error(`User ID "${nextUid}" is already assigned to a Staff account.`);
      }

      erpDb.adminCredentials = {
        userId: nextUid,
        password: hashPasswordScrypt(nextPwd),
      };
      await queueDiskPersist();

      const token = issueAdminToken(nextUid);
      return {
        userId: nextUid,
        displayName: 'Master Admin',
        role: 'Admin',
        isMasterAdmin: true,
        branchCode: 'ALL',
        workspaceUid: 'drc_master_workspace',
        staffAccount: null,
        loggedInAt: Date.now(),
        adminToken: token,
        sessionToken: token,
      };
    });

    setErpSessionCookie(req, res, updatedSession.adminToken);
    res.json({ ok: true, session: updatedSession });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update Admin credentials.' });
  }
});

app.get('/api/erp/state', (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;
  res.json({ ok: true, state: getPublicErpState(authCtx.isMasterAdmin) });
});

app.get('/api/erp/stream', (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseClients.set(res, authCtx.isMasterAdmin);
  res.write(`data: ${JSON.stringify({ type: 'full', state: getPublicErpState(authCtx.isMasterAdmin) })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

app.post('/api/erp/upsert', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;

  const { collection: colName, id, payload, isNew } = (req.body || {}) as {
    collection?: string;
    id?: string;
    payload?: Record<string, unknown>;
    isNew?: boolean;
  };

  const col = getCollectionSafe(colName);
  if (!col || !id || !payload || typeof payload !== 'object') {
    res.status(400).json({ error: 'Invalid upsert payload.' });
    return;
  }

  if ((col === 'staff_accounts' || col === 'settings') && !authCtx.isMasterAdmin) {
    res.status(403).json({ erpAuth: true, error: `Master Admin permission required to modify ${col}.` });
    return;
  }

  const safeId = sanitizeSafeId(id);

  try {
    const resultId = await runAtomicMutation(async () => {
      const list = erpDb[col];
      const idx = list.findIndex((item) => item.id === safeId);
      const now = Date.now();

      // Server-side guard: Enforce Strict POD Lock on Lorry Hire balance payment
      if (col === 'lorry_hires') {
        const merged = idx >= 0 ? { ...list[idx], ...payload } : { ...payload };
        if (merged.balancePaid === true) {
          const hasPod =
            merged.podReceived === true &&
            typeof merged.podReceiveDate === 'string' &&
            merged.podReceiveDate.length >= 8 &&
            typeof merged.podFileName === 'string' &&
            merged.podFileName.length >= 1;
          if (!hasPod) {
            throw new Error(
              'POD Lock Active: Signed POD scan and POD Receive Date are mandatory before releasing balance payment.'
            );
          }
        }
      }

      if (idx >= 0) {
        const existing = list[idx];
        list[idx] = {
          ...existing,
          ...payload,
          id: safeId,
          createdAt: existing.createdAt ?? now,
          updatedAt: now,
        };
      } else {
        list.push({
          ...payload,
          id: safeId,
          createdAt: isNew ? now : (payload.createdAt ?? now),
          updatedAt: now,
        });
      }

      await queueDiskPersist();
      broadcastCollections([col]);
      return safeId;
    });

    res.json({ ok: true, id: resultId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Upsert failed' });
  }
});

app.post('/api/erp/bulk-upsert', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;

  const { collection: colName, items } = (req.body || {}) as {
    collection?: string;
    items?: Array<Record<string, unknown>>;
  };

  const col = getCollectionSafe(colName);
  if (!col || !Array.isArray(items)) {
    res.status(400).json({ error: 'Invalid bulk import payload.' });
    return;
  }

  if ((col === 'staff_accounts' || col === 'settings') && !authCtx.isMasterAdmin) {
    res.status(403).json({ erpAuth: true, error: `Master Admin permission required to modify ${col}.` });
    return;
  }

  const importedCount = await runAtomicMutation(async () => {
    const map = new Map(erpDb[col].map((d) => [d.id, d]));
    const now = Date.now();
    let count = 0;

    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const safeId = sanitizeSafeId(String(rawItem.id || makeDocId(col.slice(0, 4))));
      const existing = map.get(safeId);
      map.set(safeId, {
        ...(existing || {}),
        ...rawItem,
        id: safeId,
        createdAt: existing?.createdAt ?? rawItem.createdAt ?? now,
        updatedAt: now,
      });
      count++;
    }

    erpDb[col] = Array.from(map.values());
    await queueDiskPersist();
    broadcastCollections([col]);
    return count;
  });

  res.json({ ok: true, count: importedCount });
});

app.post('/api/erp/delete', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;

  const { collection: colName, id } = (req.body || {}) as {
    collection?: string;
    id?: string;
  };
  const col = getCollectionSafe(colName);
  if (!col || !id) {
    res.status(400).json({ error: 'Invalid delete request.' });
    return;
  }

  if ((col === 'staff_accounts' || col === 'settings') && !authCtx.isMasterAdmin) {
    res.status(403).json({ erpAuth: true, error: `Master Admin permission required to delete from ${col}.` });
    return;
  }

  await runAtomicMutation(async () => {
    erpDb[col] = erpDb[col].filter((item) => item.id !== id);
    await queueDiskPersist();
    broadcastCollections([col]);
  });

  res.json({ ok: true });
});

app.post('/api/erp/settings', async (req, res) => {
  const authCtx = requireMasterAdmin(req, res);
  if (!authCtx) return;

  const { settingId, payload } = (req.body || {}) as {
    settingId?: string;
    payload?: Record<string, unknown>;
  };
  if (!settingId || !payload) {
    res.status(400).json({ error: 'Invalid settings payload.' });
    return;
  }

  const safeId = sanitizeSafeId(settingId);
  await runAtomicMutation(async () => {
    const idx = erpDb.settings.findIndex((s) => s.id === safeId);
    const now = Date.now();
    if (idx >= 0) {
      erpDb.settings[idx] = {
        ...erpDb.settings[idx],
        ...payload,
        id: safeId,
        updatedAt: now,
      };
    } else {
      erpDb.settings.push({
        ...payload,
        id: safeId,
        updatedAt: now,
      });
    }
    await queueDiskPersist();
    broadcastCollections(['settings']);
  });

  res.json({ ok: true });
});

app.post('/api/erp/counter/next', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;
  const { type, fy, branchCode, staffCode, ownerUid } = (req.body || {}) as {
    type?: 'cn' | 'invoice' | 'quotation' | 'tx';
    fy?: string;
    branchCode?: string;
    staffCode?: string;
    ownerUid?: string;
  };

  if (!type || !['cn', 'invoice', 'quotation', 'tx'].includes(type)) {
    res.status(400).json({ error: 'Invalid counter type.' });
    return;
  }

  const fyStr = String(fy || '2026-2027');
  const fySafe = fyStr.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 12) || '2026_2027';
  const counterId = `counter_${type}_${fySafe}`;
  const fyShort = formatFyShortServer(fyStr);
  const branchTag = branchShortPrefixServer(branchCode || 'KOL-HQ');
  const prefixMap = {
    cn: branchTag,
    invoice: branchTag,
    quotation: 'QTN',
    tx: 'TRN',
  } as const;

  const result = await runAtomicMutation(async () => {
    const idx = erpDb.counters.findIndex((c) => c.id === counterId);
    const now = Date.now();
    let nextSeq = 1;

    if (idx < 0) {
      erpDb.counters.push({
        id: counterId,
        seq: 1,
        prefix: prefixMap[type],
        fy: fyStr.slice(0, 12),
        branchCode: String(branchCode || 'KOL-HQ').slice(0, 32),
        lastUpdatedBy: String(staffCode || 'ADMIN').slice(0, 64),
        ownerUid: ownerUid || 'drc_master_workspace',
        updatedAt: now,
      });
    } else {
      const curr = Number(erpDb.counters[idx].seq || 0);
      nextSeq = Number.isFinite(curr) && curr >= 1 ? Math.floor(curr) + 1 : 1;
      erpDb.counters[idx] = {
        ...erpDb.counters[idx],
        seq: nextSeq,
        branchCode: String(branchCode || 'KOL-HQ').slice(0, 32),
        lastUpdatedBy: String(staffCode || 'ADMIN').slice(0, 64),
        updatedAt: now,
      };
    }

    await queueDiskPersist();
    broadcastCollections(['counters']);

    let formattedNo = '';
    if (type === 'cn') {
      formattedNo = `${branchTag}-${146 + nextSeq}/${fyShort}`;
    } else if (type === 'invoice') {
      formattedNo = `${branchTag}/${104 + nextSeq}/${fyShort}`;
    } else if (type === 'quotation') {
      const fyStartYear = fyStr.split('-')[0] || '2026';
      formattedNo = `QTN/${fyStartYear}/${String(18 + nextSeq).padStart(3, '0')}`;
    } else {
      formattedNo = `TRN${String(5 + nextSeq).padStart(3, '0')}`;
    }

    return { formattedNo, seq: nextSeq };
  });

  res.json({ ok: true, ...result });
});

app.post('/api/erp/presence', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;
  const params = (req.body || {}) as {
    ownerUid?: string;
    staffCode?: string;
    displayName?: string;
    role?: string;
    branchCode?: string;
    activeModule?: string;
    deviceType?: string;
    status?: 'online' | 'offline';
  };

  const safeStaff = String(params.staffCode || 'ADMIN')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 32);
  const safeUid = String(params.ownerUid || 'drc_master_workspace')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 64);
  const presenceId = `pres_${safeUid}_${safeStaff}`.slice(0, 128);

  await runAtomicMutation(async () => {
    const idx = erpDb.presence.findIndex((p) => p.id === presenceId);
    const entry: ErpDoc = {
      id: presenceId,
      staffCode: safeStaff,
      ownerUid: params.ownerUid || 'drc_master_workspace',
      displayName: String(params.displayName || 'Operator').slice(0, 100),
      role: String(params.role || 'Admin').slice(0, 32),
      branchCode: String(params.branchCode || 'KOL-HQ').slice(0, 32),
      activeModule: String(params.activeModule || 'dashboard').slice(0, 64),
      deviceType: String(params.deviceType || 'Desktop').slice(0, 40),
      status: params.status === 'offline' ? 'offline' : 'online',
      lastSeenAt: Date.now(),
    };

    if (idx >= 0) {
      erpDb.presence[idx] = entry;
    } else {
      erpDb.presence.push(entry);
    }

    await queueDiskPersist();
    broadcastCollections(['presence']);
  });

  res.json({ ok: true });
});

app.post('/api/erp/activity', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;
  const params = (req.body || {}) as {
    action?: string;
    module?: string;
    docRefCode?: string;
    summary?: string;
    staffCode?: string;
    staffName?: string;
    branchCode?: string;
    ownerUid?: string;
  };

  await runAtomicMutation(async () => {
    const entry: ErpDoc = {
      id: makeDocId('act'),
      action: String(params.action || 'Action').slice(0, 80),
      module: String(params.module || 'ERP').slice(0, 40),
      docRefCode: String(params.docRefCode || '').slice(0, 80),
      summary: String(params.summary || '').slice(0, 300),
      staffCode: String(params.staffCode || 'ADMIN').slice(0, 32),
      staffName: String(params.staffName || params.staffCode || 'Admin').slice(0, 100),
      branchCode: String(params.branchCode || 'KOL-HQ').slice(0, 32),
      ownerUid: params.ownerUid || 'drc_master_workspace',
      createdAt: Date.now(),
    };

    erpDb.activity_logs = [entry, ...erpDb.activity_logs].slice(0, 500);
    await queueDiskPersist();
    broadcastCollections(['activity_logs']);
  });

  res.json({ ok: true });
});

app.post('/api/erp/seed', async (req, res) => {
  const authCtx = requireMasterAdmin(req, res);
  if (!authCtx) return;
  const { ownerUid = 'drc_master_workspace' } = (req.body || {}) as { ownerUid?: string };
  const today = todayIsoServer();
  const now = Date.now();

  await runAtomicMutation(async () => {
    const mergeById = (col: CollectionKey, rows: ErpDoc[]) => {
      const map = new Map(erpDb[col].map((d) => [d.id, d]));
      for (const r of rows) {
        if (!map.has(r.id)) {
          map.set(r.id, { ...r, createdAt: now, updatedAt: now });
        }
      }
      erpDb[col] = Array.from(map.values());
    };

    mergeById('parties', [
      {
        id: 'party_sample_0',
        name: 'PARUCCO FUNDRY P LTD',
        partyType: 'Customer',
        address: '142/1 G T ROAD SERAMPORE HOOGHLY',
        gstin: '19AADCP0740Q1Z1',
        pan: 'AADCP0740Q',
        phone: '9830123456',
        email: 'accounts@parucco.in',
        openingBalance: 0,
        currentBalance: 179950,
        balanceType: 'Dr',
        ownerUid,
      },
      {
        id: 'party_sample_1',
        name: 'BENGAL IRON CORPORATION',
        partyType: 'Customer',
        address: 'RG/Office- P-5 C.I.T Road Scheme Vim PHO, Kolkata-700054',
        gstin: '19AACFB7509H1ZG',
        pan: 'AACFB7509H',
        phone: '9831044556',
        email: 'billing@bengaliron.com',
        openingBalance: 45000,
        currentBalance: 120000,
        balanceType: 'Dr',
        ownerUid,
      },
      {
        id: 'party_sample_2',
        name: 'M/s. Krishi Bharati',
        partyType: 'Consignor',
        address: '353, B.B Housing, PO-Shyamnagar, 24 PGS(N)',
        gstin: '19AAHFK8744E1ZP',
        pan: 'AAHFK8744E',
        phone: '9830556677',
        email: 'dispatch@krishibharati.in',
        openingBalance: 0,
        currentBalance: 62744,
        balanceType: 'Dr',
        ownerUid,
      },
      {
        id: 'party_sample_3',
        name: 'Bikash Ghosh Fleet Owners',
        partyType: 'TruckOwner',
        address: 'Dankuni Transport Nagar, Hooghly',
        gstin: '',
        pan: 'BKPGH4412L',
        phone: '9733112233',
        email: '',
        openingBalance: 0,
        currentBalance: 32000,
        balanceType: 'Cr',
        ownerUid,
      },
    ]);

    mergeById('vehicles', [
      {
        id: 'veh_sample_0',
        truckNo: 'WB23C6597',
        vehicleType: '22 FT Open Trailer',
        ownerName: 'Dolphin Road Carrier Fleet',
        ownerPhone: '9062167077',
        engineNo: 'B591803251H63458725',
        chassisNo: 'MAT466420F1H19488',
        fitnessExpiry: '2027-06-15',
        insuranceExpiry: '2027-05-20',
        permitExpiry: '2027-08-01',
        pucExpiry: '2027-02-15',
        ownerUid,
      },
      {
        id: 'veh_sample_1',
        truckNo: 'WB51B0800',
        vehicleType: '16 Ton 6-Wheeler',
        ownerName: 'Bikash Ghosh',
        ownerPhone: '9733112233',
        engineNo: '497TCIC441122',
        chassisNo: 'MAT448120K1B08811',
        fitnessExpiry: '2026-10-15',
        insuranceExpiry: '2026-11-30',
        permitExpiry: '2027-03-10',
        pucExpiry: '2026-11-01',
        ownerUid,
      },
      {
        id: 'veh_sample_2',
        truckNo: 'WB57C4332',
        vehicleType: '32 FT Container',
        ownerName: 'Saha Transport Syndicate',
        ownerPhone: '9674115666',
        engineNo: 'ISBE67001122',
        chassisNo: 'MAT559011L1C4332',
        fitnessExpiry: '2027-09-12',
        insuranceExpiry: '2027-04-04',
        permitExpiry: '2027-10-15',
        pucExpiry: '2027-03-01',
        ownerUid,
      },
    ]);

    mergeById('drivers', [
      {
        id: 'drv_sample_0',
        name: 'Raju Shaw',
        dlNo: 'WB-512008000488',
        dlExpiry: '2026-11-01',
        phone: '9831990011',
        address: 'N-24 PGS, West Bengal',
        ownerUid,
      },
      {
        id: 'drv_sample_1',
        name: 'Manoj Kumar Yadav',
        dlNo: 'WB-232015009812',
        dlExpiry: '2028-05-19',
        phone: '9830778899',
        address: 'Dankuni, Hooghly',
        ownerUid,
      },
    ]);

    mergeById('consignments', [
      {
        id: 'cn_sample_0',
        cnNo: 'KOL/118/26-27',
        cnDate: '2026-10-09',
        deliveryOffice: 'PETRAPOLE / DHAKA BORDER',
        consignorName: 'PARUCCO FUNDRY P LTD',
        consignorAddress: '142/1 G T ROAD SERAMPORE HOOGHLY',
        consignorGstin: '19AADCP0740Q1Z1',
        consigneeName: 'BENGAL TEA MACHINERY LTD',
        consigneeAddress: 'DHAKA, BANGLADESH',
        consigneeGstin: '',
        packages: '42',
        particulars: 'TEA MACHINERY PARTS AS PER CHALLAN',
        nettWeight: 14.5,
        grossWeight: 15.2,
        loadingCharge: 0,
        unloadingCharge: 9300,
        returnLorryCharge: 0,
        sttCharge: 150,
        totalFreight: 157000,
        paidAmount: 0,
        toPayAmount: 157000,
        taxInvNo: 'PFPL/26-27/E/21',
        taxInvDate: '2026-10-09',
        ewayBillNo: '871768055110',
        ewayBillDate: '2026-10-09',
        valueOfGoods: 1850000,
        truckNo: 'WB23C6597',
        fromCity: 'HOOGHLY',
        toCity: 'BANGLADESH (DHAKA)',
        engineNo: 'B591803251H63458725',
        chassisNo: 'MAT466420F1H19488',
        ownerName: 'Dolphin Road Carrier Fleet',
        driverName: 'Manoj Kumar Yadav',
        driverDlNo: 'WB-232015009812',
        gstPaidBy: 'Consignee (RCM)',
        insuranceStatus: 'The Customer has not insured the consignment',
        billed: true,
        invoiceId: 'sample_inv_104',
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
      {
        id: 'cn_sample_1',
        cnNo: 'KOL-146/26-27',
        cnDate: '2026-11-10',
        deliveryOffice: 'SILIGURI',
        consignorName: 'M/s. Krishi Bharati',
        consignorAddress: '353, B.B Housing, PO-Shyamnagar, 24 PGS(N)',
        consignorGstin: '19AAHFK8744E1ZP',
        consigneeName: 'M/s. Krishi Bharati (Siliguri Branch)',
        consigneeAddress: '52, C.R. Das Sarani, Siliguri',
        consigneeGstin: '19AAHFK8744E1ZP',
        packages: '400',
        particulars: '400 Nos of Univenmi Compost 50 Kg HSN 310100 As per challan attached',
        nettWeight: 20,
        grossWeight: 20,
        loadingCharge: 0,
        unloadingCharge: 0,
        returnLorryCharge: 0,
        sttCharge: 0,
        totalFreight: 42500,
        paidAmount: 0,
        toPayAmount: 42500,
        taxInvNo: 'KB/TRF/214/26-27',
        taxInvDate: '2026-11-10',
        ewayBillNo: '871768055885',
        ewayBillDate: '2026-11-10',
        valueOfGoods: 162744,
        truckNo: 'WB51B0800',
        fromCity: 'N-24 PGS',
        toCity: 'SILIGURI',
        engineNo: 'B591803251H63458725',
        chassisNo: 'MAT466420F1H19488',
        ownerName: 'Bikash Ghosh',
        driverName: 'Raju Shaw',
        driverDlNo: 'WB-512008000488',
        gstPaidBy: 'Consignee (RCM)',
        insuranceStatus: 'The Customer has not insured the consignment',
        billed: false,
        invoiceId: '',
        branchCode: 'SILIGURI',
        createdByStaff: 'DRC-STAFF-01',
        ownerUid,
      },
    ]);

    mergeById('invoices', [
      {
        id: 'sample_inv_104',
        invoiceNo: 'KOL/104/26-27',
        invoiceDate: '2026-10-23',
        dueDate: '2026-10-30',
        partyName: 'PARUCCO FUNDRY P LTD',
        partyAddress: '142/1 G T ROAD SERAMPORE HOOGHLY',
        partyGstin: '19AADCP0740Q1Z1',
        partyPan: 'AADCP0740Q',
        sac: '996791',
        reverseCharge: true,
        gstRate: 5,
        cgstAmt: 4498.75,
        sgstAmt: 4498.75,
        igstAmt: 0,
        totalTax: 8997.5,
        freightCharges: 157000,
        detentionCharges: 13500,
        unloadingCharges: 9300,
        stCharges: 150,
        grandTotal: 179950,
        paidAmount: 0,
        status: 'Unpaid',
        remarks: '1) INV- PFPL/26-27/E/21',
        consignmentRows: [
          {
            cnNo: 'KOL/118/26-27',
            cnDate: '2026-10-09',
            vehicle: 'WB23C6597',
            from: 'HOOGHLY',
            to: 'BANGLADESH (DHAKA)',
            weight: 0,
            ratePerMt: 157000,
            freight: 157000,
            description: 'TEA MACHINERY',
          },
        ],
        annexureLorries: [
          {
            cnNo: 'KOL/118/26-27',
            lorryNumbers: 'WB57C4332; WB15B7288',
          },
        ],
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
    ]);

    mergeById('lorry_hires', [
      {
        id: 'hire_sample_0',
        cnNo: 'KOL-146/26-27',
        cnDate: '2026-11-10',
        truckNo: 'WB51B0800',
        ownerName: 'Bikash Ghosh',
        fromCity: 'N-24 PGS',
        toCity: 'SILIGURI',
        hireAmount: 36000,
        advancePaid: 15000,
        balancePayable: 21000,
        podReceived: false,
        podReceiveDate: '',
        podImageDataUrl: '',
        podFileName: '',
        balancePaid: false,
        balancePaidDate: '',
        paymentMode: '',
        paymentRef: '',
        branchCode: 'SILIGURI',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
    ]);

    mergeById('transactions', [
      {
        id: 'tx_sample_0',
        txCode: 'TRN001',
        txDate: today,
        txType: 'Income',
        ledgerAccount: 'Customer A/c',
        partyName: 'ABC Transport Ltd.',
        amount: 50000,
        narration: 'Freight Charges for Kolkata',
        paymentMode: 'Bank Transfer',
        referenceNo: 'RT-2026-1111',
        linkedCnNo: '',
        linkedInvoiceNo: '',
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
      {
        id: 'tx_sample_1',
        txCode: 'TRN002',
        txDate: '2026-11-10',
        txType: 'Expense',
        ledgerAccount: 'Diesel & Fuel A/c',
        partyName: 'Fuel Station',
        amount: 12500,
        narration: 'Diesel Expense',
        paymentMode: 'Cash',
        referenceNo: 'CSH-109',
        linkedCnNo: 'KOL-146/26-27',
        linkedInvoiceNo: '',
        branchCode: 'HOWRAH',
        createdByStaff: 'DRC-STAFF-02',
        ownerUid,
      },
      {
        id: 'tx_sample_2',
        txCode: 'TRN003',
        txDate: '2026-11-09',
        txType: 'Income',
        ledgerAccount: 'Customer A/c',
        partyName: 'XYZ Logistics',
        amount: 75000,
        narration: 'Booking Payment',
        paymentMode: 'NEFT',
        referenceNo: 'NEFT-88210',
        linkedCnNo: '',
        linkedInvoiceNo: '',
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
      {
        id: 'tx_sample_3',
        txCode: 'TRN004',
        txDate: '2026-11-08',
        txType: 'Expense',
        ledgerAccount: 'Highway Toll A/c',
        partyName: 'Toll Tax',
        amount: 6200,
        narration: 'Highway Toll',
        paymentMode: 'Cash',
        referenceNo: 'FASTAG-441',
        linkedCnNo: '',
        linkedInvoiceNo: '',
        branchCode: 'DANKUNI',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
      {
        id: 'tx_sample_4',
        txCode: 'TRN005',
        txDate: '2026-11-07',
        txType: 'Income',
        ledgerAccount: 'Customer A/c',
        partyName: 'DEF Carriers',
        amount: 62000,
        narration: 'Transport Charges',
        paymentMode: 'Bank Transfer',
        referenceNo: 'PNB-99412',
        linkedCnNo: '',
        linkedInvoiceNo: '',
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
    ]);

    mergeById('quotations', [
      {
        id: 'quote_sample_0',
        quotationNo: 'QTN/2026/018',
        quotationDate: today,
        partyName: 'BENGAL IRON CORPORATION',
        partyAddress: 'P-5 C.I.T Road, Kolkata-700054',
        partyGstin: '19AACFB7509H1ZG',
        subject: 'To Vehicles Freight Rate Quotation',
        validityText: '7 Days After Lorry Unloading',
        vehicleType: '09 TON Closed / Open Lorry',
        freight: 34500,
        loadingCharge: 'NO Extra Charges',
        unloadingCharge: 'YES Extra Charges',
        parkingCharge: 'YES Extra Charges',
        detentionCharge: 'YES Extra Charges',
        tonGuarantee: '09 TON Loading Capacity',
        destination: 'KOLKATA to SILIGURI',
        advancePay: 'No Advance Before Lorry Loading',
        entryPoint: 'As Applicable',
        branchCode: 'KOL-HQ',
        createdByStaff: 'ADMIN',
        ownerUid,
      },
    ]);

    await queueDiskPersist();
    broadcastEvent((isAdmin) => ({ type: 'full', state: getPublicErpState(isAdmin) }));
  });

  res.json({ ok: true });
});

app.post('/api/erp/restore', async (req, res) => {
  const authCtx = requireMasterAdmin(req, res);
  if (!authCtx) return;
  const payload = (req.body || {}) as Record<string, unknown>;
  await runAtomicMutation(async () => {
    const restorableCols: CollectionKey[] = [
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
      'staff_accounts',
      'counters',
      'logistics_parties',
      'logistics_vehicles',
      'logistics_drivers',
      'logistics_dockets',
      'logistics_manifests',
      'logistics_invoices',
      'logistics_ledgers',
    ];
    for (const col of restorableCols) {
      const incoming = payload[col];
      if (Array.isArray(incoming)) {
        const map = new Map(erpDb[col].map((d) => [d.id, d]));
        for (const row of incoming) {
          if (row && typeof row === 'object' && typeof (row as ErpDoc).id === 'string') {
            const docItem = row as ErpDoc;
            map.set(docItem.id, docItem);
          }
        }
        erpDb[col] = Array.from(map.values());
      }
    }
    await queueDiskPersist();
    broadcastEvent((isAdmin) => ({ type: 'full', state: getPublicErpState(isAdmin) }));
  });
  res.json({ ok: true });
});

// ============================================================================
// Autonomous Multi-AI Engine (24h ListModels Cache + Universal AI Fallback)
// Primary: Auto-selected newest active Gemini (via ListModels API, 24h cached)
// Fallback 1: Optional OpenAI (ChatGPT) | Fallback 2: Optional Anthropic (Claude)
// Fallback 3: 100% Graceful Offline / Manual ERP Mode (zero crashes)
// ============================================================================

const AI_CONFIG_FILE = path.join(DATA_DIR, 'drc-ai-fallback-config.json');
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const BASELINE_GEMINI_MODEL = 'gemini-4-hydrogen';

interface ServerAiFallbackConfig {
  signingSecret: string;
  openaiApiKey: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicModel: string;
  updatedAt: number;
}

function loadServerAiConfig(): ServerAiFallbackConfig {
  const fallback: ServerAiFallbackConfig = {
    signingSecret: crypto.randomBytes(32).toString('hex'),
    openaiApiKey: '',
    openaiModel: 'gpt-4o-mini',
    anthropicApiKey: '',
    anthropicModel: 'claude-sonnet-4-20250514',
    updatedAt: Date.now(),
  };
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(AI_CONFIG_FILE)) {
      fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(fallback, null, 2), 'utf8');
      return fallback;
    }
    const parsed = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8')) as Partial<ServerAiFallbackConfig>;
    return {
      signingSecret:
        typeof parsed.signingSecret === 'string' && parsed.signingSecret.length >= 32
          ? parsed.signingSecret
          : fallback.signingSecret,
      openaiApiKey: typeof parsed.openaiApiKey === 'string' ? parsed.openaiApiKey.trim() : '',
      openaiModel:
        typeof parsed.openaiModel === 'string' && parsed.openaiModel.trim()
          ? parsed.openaiModel.trim()
          : 'gpt-4o-mini',
      anthropicApiKey: typeof parsed.anthropicApiKey === 'string' ? parsed.anthropicApiKey.trim() : '',
      anthropicModel:
        typeof parsed.anthropicModel === 'string' && parsed.anthropicModel.trim()
          ? parsed.anthropicModel.trim()
          : 'claude-sonnet-4-20250514',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return fallback;
  }
}

let serverAiConfig: ServerAiFallbackConfig = loadServerAiConfig();

async function saveServerAiConfig(next: ServerAiFallbackConfig): Promise<void> {
  serverAiConfig = next;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fsp.mkdir(DATA_DIR, { recursive: true });
    }
    const tmp = `${AI_CONFIG_FILE}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
    await fsp.rename(tmp, AI_CONFIG_FILE);
  } catch (err) {
    console.error('AI fallback config persist warning:', err);
  }
}

function issueAdminToken(userId: string): string {
  return issueErpSessionToken({
    uid: userId,
    role: 'master_admin',
    isMasterAdmin: true,
    branchCode: 'ALL',
  });
}

function isMasterAdminAuthorized(req: Request, bodyAdminPassword?: unknown): boolean {
  const authCtx = resolveErpAuth(req);
  if (authCtx?.isMasterAdmin) return true;
  const pwd = typeof bodyAdminPassword === 'string' ? bodyAdminPassword.trim() : '';
  if (pwd && verifyStoredSecret(pwd, erpDb.adminCredentials.password)) {
    return true;
  }
  return false;
}

app.post('/api/erp/wipe', async (req, res) => {
  const { adminPassword, collections: requestedCols } = (req.body || {}) as {
    adminPassword?: string;
    collections?: string[];
  };
  if (!isMasterAdminAuthorized(req, adminPassword)) {
    res.status(401).json({
      erpAuth: true,
      error: 'Invalid Master Admin password. Clean-slate reset denied.',
    });
    return;
  }

  const allWipeCols: CollectionKey[] = [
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
  ];
  const wipeCols: CollectionKey[] =
    Array.isArray(requestedCols) && requestedCols.length > 0
      ? allWipeCols.filter((c) => requestedCols.includes(c))
      : allWipeCols;

  let clearedDocs = 0;
  await runAtomicMutation(async () => {
    for (const col of wipeCols) {
      clearedDocs += erpDb[col].length;
      erpDb[col] = [];
    }
    await queueDiskPersist();
    broadcastEvent((isAdmin) => ({ type: 'full', state: getPublicErpState(isAdmin) }));
  });

  res.json({ ok: true, clearedDocs, wipedCollections: wipeCols.length });
});

// ============================================================================
// FoxPro Large Archive Chunked Upload & Read-Only Batch Staging Endpoints
// Strictly confined to tmp/foxpro-zip-staging; NEVER mutates erpDb/drc-erp-db.json
// ============================================================================

const FOXPRO_STAGING_ROOT = path.resolve(__dirname, 'tmp', 'foxpro-zip-staging');
const FOXPRO_REPORT_DIR = path.resolve(__dirname, 'tmp', 'foxpro-scan-report');
const MAX_FOXPRO_ZIP_UPLOAD_BYTES = 1536 * 1024 * 1024; // 1.5 GB
const MAX_FOXPRO_FOLDER_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2.0 GB
const MAX_FOXPRO_SINGLE_FILE_BYTES = 512 * 1024 * 1024; // 512 MB
const FOXPRO_FOLDER_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB

const FOXPRO_BLOCKED_DANGEROUS_EXTS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'ps1', 'sh', 'js', 'mjs', 'cjs',
  'vbs', 'html', 'htm', 'svg', 'php', 'scr', 'dll', 'jar', 'apk',
  'com', 'pif',
]);

function isUnsafeFoxproFileName(leafName: string): boolean {
  const clean = String(leafName || '').trim().toLowerCase();
  if (!clean) return true;
  const parts = clean.split('.').filter(Boolean);
  if (parts.length === 0) return true;
  const finalExt = parts.length > 1 ? parts[parts.length - 1] : '';
  if (finalExt && FOXPRO_BLOCKED_DANGEROUS_EXTS.has(finalExt)) return true;
  return parts.slice(1, -1).some((seg) => FOXPRO_BLOCKED_DANGEROUS_EXTS.has(seg));
}

function normalizeFoxproRelPath(rawRelPath: unknown): string | null {
  let clean = String(rawRelPath || '').replace(/\\/g, '/').trim();
  if (!clean || clean.includes('\0')) return null;
  if (/^[a-zA-Z]:/.test(clean)) return null;
  clean = clean.replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
}

interface FoxproFolderFileMeta {
  relativePath: string;
  sizeBytes: number;
  receivedBytes: number;
  expectedSha256?: string;
  actualSha256?: string;
  verifiedSha256: boolean;
  status: 'pending' | 'uploading' | 'verified' | 'error';
  lastModified?: number;
  ext: string;
  errorMessage?: string;
}

interface FoxproFolderSessionMeta {
  type: 'folder';
  sessionId: string;
  rootFolderName: string;
  totalFiles: number;
  totalBytes: number;
  createdAt: number;
  updatedAt: number;
  duplicateRelativePaths: Array<{
    relativePath: string;
    duplicateOf: string;
    sizeBytes: number;
  }>;
  files: Record<string, FoxproFolderFileMeta>;
}

const foxproSessionLocks = new Map<string, Promise<unknown>>();

async function withFoxproSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const prev = foxproSessionLocks.get(sessionId) || Promise.resolve();
  const next = prev.then(fn, fn);
  foxproSessionLocks.set(sessionId, next);
  try {
    return await next;
  } finally {
    if (foxproSessionLocks.get(sessionId) === next) {
      foxproSessionLocks.delete(sessionId);
    }
  }
}

async function computeFileSha256Stream(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', (err) => reject(err));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function inspectDbfHeaderReadOnly(
  filePath: string
): Promise<{ valid: boolean; hasMemoFlag: boolean; memoFields: string[] }> {
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(filePath, 'r');
    const stat = await fh.stat();
    if (stat.size < 32) {
      return { valid: false, hasMemoFlag: false, memoFields: [] };
    }
    const headerBuf = Buffer.alloc(32);
    await fh.read(headerBuf, 0, 32, 0);
    const version = headerBuf[0];
    const headerLength = headerBuf.readUInt16LE(8);
    const hasVersionMemoFlag =
      (version & 0x80) === 0x80 || version === 0x30 || version === 0x31 || version === 0x32 || version === 0xf5;
    if (headerLength < 33 || headerLength > Math.min(stat.size, 65535)) {
      return { valid: stat.size >= 32, hasMemoFlag: hasVersionMemoFlag, memoFields: [] };
    }
    const descLen = headerLength - 32;
    const descBuf = Buffer.alloc(descLen);
    await fh.read(descBuf, 0, descLen, 32);
    const memoFields: string[] = [];
    for (let off = 0; off + 32 <= descBuf.length; off += 32) {
      if (descBuf[off] === 0x0d) break;
      const rawName = descBuf.subarray(off, off + 11);
      const nullIdx = rawName.indexOf(0);
      const name = rawName
        .subarray(0, nullIdx >= 0 ? nullIdx : 11)
        .toString('ascii')
        .trim();
      const fieldType = String.fromCharCode(descBuf[off + 11]).toUpperCase();
      if (fieldType === 'M' && name && name.toUpperCase() !== '_NULLFLAGS') {
        memoFields.push(name);
      }
    }
    return {
      valid: true,
      hasMemoFlag: hasVersionMemoFlag || memoFields.length > 0,
      memoFields,
    };
  } catch {
    return { valid: false, hasMemoFlag: false, memoFields: [] };
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

function resolveFoxproSessionDir(rawSessionId: unknown): { sessionId: string; dir: string } | null {
  const clean = String(rawSessionId || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{8,64}$/.test(clean)) return null;
  const resolved = path.resolve(FOXPRO_STAGING_ROOT, clean);
  if (!resolved.startsWith(FOXPRO_STAGING_ROOT + path.sep)) return null;
  return { sessionId: clean, dir: resolved };
}

function resolveInsideDir(baseDir: string, relPath: string): string | null {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('\0')) return null;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
  const resolved = path.resolve(baseDir, ...parts);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

app.post('/api/foxpro/upload-init', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const { sessionId: reqSessionId, fileName, totalBytes, expectedSha256, lastModified } = (req.body || {}) as {
    sessionId?: string;
    fileName?: string;
    totalBytes?: number;
    expectedSha256?: string;
    lastModified?: number;
  };
  const safeName = path.basename(String(fileName || 'foxpro_archive.zip')).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!safeName.toLowerCase().endsWith('.zip')) {
    res.status(400).json({ ok: false, error: 'Only .ZIP archives are accepted in chunked archive staging.' });
    return;
  }
  const sizeNum = Number(totalBytes || 0);
  if (!Number.isFinite(sizeNum) || sizeNum <= 0 || sizeNum > MAX_FOXPRO_ZIP_UPLOAD_BYTES) {
    res.status(400).json({ ok: false, error: 'Archive size exceeds 1.5 GB staging limit or is invalid.' });
    return;
  }

  // Resume existing staged ZIP session if sessionId + fileName + totalBytes match
  const requestedExisting = reqSessionId ? resolveFoxproSessionDir(reqSessionId) : null;
  if (
    requestedExisting &&
    fs.existsSync(path.join(requestedExisting.dir, 'meta.json')) &&
    fs.existsSync(path.join(requestedExisting.dir, 'archive.zip'))
  ) {
    const resumedMeta = await withFoxproSessionLock(requestedExisting.sessionId, async () => {
      const metaPath = path.join(requestedExisting.dir, 'meta.json');
      const archivePath = path.join(requestedExisting.dir, 'archive.zip');
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as {
        sessionId: string;
        fileName: string;
        totalBytes: number;
        receivedBytes: number;
        expectedSha256?: string;
        actualSha256?: string;
        verifiedSha256?: boolean;
        lastModified?: number;
        createdAt: number;
        updatedAt?: number;
      };
      if (meta.fileName !== safeName || meta.totalBytes !== sizeNum) {
        return null;
      }
      const stat = await fsp.stat(archivePath);
      meta.receivedBytes = Math.min(sizeNum, stat.size);
      meta.updatedAt = Date.now();
      await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
      return meta;
    });
    if (resumedMeta) {
      res.json({
        ok: true,
        resumed: true,
        sessionId: resumedMeta.sessionId,
        fileName: resumedMeta.fileName,
        totalBytes: resumedMeta.totalBytes,
        receivedBytes: resumedMeta.receivedBytes,
        verifiedSha256: Boolean(resumedMeta.verifiedSha256),
        maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
      });
      return;
    }
  }

  const sessionId = crypto.randomUUID().toLowerCase();
  const resolved = resolveFoxproSessionDir(sessionId);
  if (!resolved) {
    res.status(500).json({ ok: false, error: 'Failed to create staging directory.' });
    return;
  }
  await fsp.mkdir(resolved.dir, { recursive: true });
  await fsp.writeFile(path.join(resolved.dir, 'archive.zip'), Buffer.alloc(0));
  const cleanExpectedSha =
    typeof expectedSha256 === 'string' && /^[a-f0-9]{64}$/i.test(expectedSha256.trim())
      ? expectedSha256.trim().toLowerCase()
      : undefined;
  await fsp.writeFile(
    path.join(resolved.dir, 'meta.json'),
    JSON.stringify(
      {
        type: 'zip',
        sessionId,
        fileName: safeName,
        totalBytes: sizeNum,
        receivedBytes: 0,
        ...(cleanExpectedSha ? { expectedSha256: cleanExpectedSha } : {}),
        ...(Number.isFinite(Number(lastModified)) ? { lastModified: Number(lastModified) } : {}),
        verifiedSha256: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      null,
      2
    ),
    'utf8'
  );
  res.json({
    ok: true,
    resumed: false,
    sessionId,
    fileName: safeName,
    totalBytes: sizeNum,
    receivedBytes: 0,
    verifiedSha256: false,
    maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
  });
});

app.get('/api/foxpro/upload-status', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir(req.query.sessionId);
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }
  const metaPath = path.join(session.dir, 'meta.json');
  const archivePath = path.join(session.dir, 'archive.zip');
  if (!fs.existsSync(metaPath) || !fs.existsSync(archivePath)) {
    res.status(404).json({ ok: false, error: 'ZIP upload session not found.' });
    return;
  }
  const statusSnapshot = await withFoxproSessionLock(session.sessionId, async () => {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as {
      sessionId: string;
      fileName: string;
      totalBytes: number;
      receivedBytes: number;
      actualSha256?: string;
      verifiedSha256?: boolean;
      lastModified?: number;
      updatedAt?: number;
    };
    const stat = await fsp.stat(archivePath);
    if (meta.receivedBytes !== stat.size) {
      meta.receivedBytes = stat.size;
      meta.updatedAt = Date.now();
      await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
    }
    return meta;
  });
  res.json({
    ok: true,
    sessionId: statusSnapshot.sessionId,
    fileName: statusSnapshot.fileName,
    totalBytes: statusSnapshot.totalBytes,
    receivedBytes: statusSnapshot.receivedBytes,
    actualSha256: statusSnapshot.actualSha256,
    verifiedSha256: Boolean(statusSnapshot.verifiedSha256),
    lastModified: statusSnapshot.lastModified,
    maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
  });
});

app.post(
  '/api/foxpro/upload-chunk',
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  async (req, res) => {
    if (!isMasterAdminAuthorized(req)) {
      res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
      return;
    }
    const session = resolveFoxproSessionDir(req.query.sessionId);
    const offset = Number(req.query.offset ?? -1);
    const chunkShaHeader =
      typeof req.query.chunkSha256 === 'string' ? req.query.chunkSha256.trim().toLowerCase() : '';
    const fileShaHeader =
      typeof req.query.fileSha256 === 'string' ? req.query.fileSha256.trim().toLowerCase() : '';
    if (!session || !Number.isInteger(offset) || offset < 0) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId or chunk offset.' });
      return;
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.byteLength === 0) {
      res.status(400).json({ ok: false, error: 'Empty chunk payload.' });
      return;
    }
    if (chunkShaHeader) {
      if (!/^[a-f0-9]{64}$/.test(chunkShaHeader)) {
        res.status(400).json({ ok: false, error: 'Invalid chunkSha256 format.' });
        return;
      }
      const actualChunkSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      if (actualChunkSha !== chunkShaHeader) {
        res.status(422).json({
          ok: false,
          error: `ZIP chunk SHA-256 mismatch at offset ${offset}.`,
        });
        return;
      }
    }
    if (fileShaHeader && !/^[a-f0-9]{64}$/.test(fileShaHeader)) {
      res.status(400).json({ ok: false, error: 'Invalid fileSha256 format.' });
      return;
    }

    const result = await withFoxproSessionLock(session.sessionId, async () => {
      const archivePath = path.join(session.dir, 'archive.zip');
      const metaPath = path.join(session.dir, 'meta.json');
      if (!fs.existsSync(archivePath) || !fs.existsSync(metaPath)) {
        return { status: 404, body: { ok: false, error: 'Upload session not found.' } };
      }
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as {
        sessionId: string;
        fileName: string;
        totalBytes: number;
        receivedBytes: number;
        expectedSha256?: string;
        actualSha256?: string;
        verifiedSha256?: boolean;
        updatedAt?: number;
      };
      const stat = await fsp.stat(archivePath);
      if (offset !== stat.size) {
        return {
          status: 409,
          body: {
            ok: false,
            expectedOffset: stat.size,
            error: `Chunk offset mismatch (expected ${stat.size}, got ${offset}).`,
          },
        };
      }
      if (stat.size + buf.byteLength > MAX_FOXPRO_ZIP_UPLOAD_BYTES || stat.size + buf.byteLength > meta.totalBytes) {
        return { status: 413, body: { ok: false, error: 'Uploaded archive exceeds declared or 1.5 GB limit.' } };
      }
      await fsp.appendFile(archivePath, buf);
      const nextSize = stat.size + buf.byteLength;
      meta.receivedBytes = nextSize;
      meta.updatedAt = Date.now();
      if (fileShaHeader) {
        meta.expectedSha256 = fileShaHeader;
      }

      if (nextSize === meta.totalBytes && meta.expectedSha256) {
        const actualSha = await computeFileSha256Stream(archivePath);
        if (actualSha !== meta.expectedSha256) {
          await fsp.writeFile(archivePath, Buffer.alloc(0));
          meta.receivedBytes = 0;
          meta.verifiedSha256 = false;
          await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
          return {
            status: 422,
            body: {
              ok: false,
              shaMismatch: true,
              expectedOffset: 0,
              error: `Full archive SHA-256 verification failed; staging archive reset for clean retry.`,
            },
          };
        }
        meta.actualSha256 = actualSha;
        meta.verifiedSha256 = true;
      }
      await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
      return {
        status: 200,
        body: {
          ok: true,
          receivedBytes: nextSize,
          fileCompleted: nextSize === meta.totalBytes,
          verifiedSha256: Boolean(meta.verifiedSha256),
          actualSha256: meta.actualSha256,
        },
      };
    });

    res.status(result.status).json(result.body);
  }
);

app.post('/api/foxpro/upload-finalize', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir((req.body || {}).sessionId);
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }
  const archivePath = path.join(session.dir, 'archive.zip');
  const metaPath = path.join(session.dir, 'meta.json');
  const extractDir = path.join(session.dir, 'extracted');
  if (!fs.existsSync(archivePath)) {
    res.status(404).json({ ok: false, error: 'Staged ZIP archive not found.' });
    return;
  }
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as {
      totalBytes?: number;
      expectedSha256?: string;
    };
    const st = await fsp.stat(archivePath);
    if (meta.totalBytes && st.size !== meta.totalBytes) {
      res.status(409).json({
        ok: false,
        expectedOffset: st.size,
        error: `Incomplete archive upload (${st.size} of ${meta.totalBytes} bytes received). Resume upload to finish remaining chunks.`,
      });
      return;
    }
  }
  const archiveSha256 = await computeFileSha256Stream(archivePath);
  const archiveStat = await fsp.stat(archivePath);
  await fsp.mkdir(extractDir, { recursive: true });

  // Safe Python read-only batch extraction (no shell, strict path confinement, nested ZIP support)
  const pyExtractScript = `
import json, os, posixpath, sys, zipfile

archive_path = sys.argv[1]
extract_dir = os.path.abspath(sys.argv[2])
manifest = []
errors = []

def safe_join(base, raw_name):
    clean = raw_name.replace('\\\\', '/').strip()
    if not clean or '\\x00' in clean:
        return None
    if len(clean) >= 2 and clean[1] == ':' and clean[0].isalpha():
        clean = clean[2:]
    clean = clean.lstrip('/')
    parts = [p for p in clean.split('/') if p]
    if not parts or any(p in ('.', '..') for p in parts):
        return None
    target = os.path.abspath(os.path.join(base, *parts))
    if not (target == base or target.startswith(base + os.sep)):
        return None
    return ('/'.join(parts), target)

def process_zip(zpath, rel_prefix, depth=0):
    with zipfile.ZipFile(zpath, 'r') as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            joined = safe_join(extract_dir, (rel_prefix + '/' if rel_prefix else '') + info.filename)
            if not joined:
                errors.append({'path': info.filename, 'reason': 'Blocked unsafe path in ZIP'})
                continue
            rel_p, abs_p = joined
            ext = os.path.splitext(rel_p)[1].lower()
            try:
                if ext == '.zip' and depth < 2:
                    os.makedirs(os.path.dirname(abs_p), exist_ok=True)
                    with zf.open(info, 'r') as src, open(abs_p, 'wb') as dst:
                        while True:
                            chunk = src.read(1024 * 1024)
                            if not chunk:
                                break
                            dst.write(chunk)
                    stem = os.path.splitext(rel_p)[0]
                    process_zip(abs_p, stem, depth + 1)
                    manifest.append({'relativePath': rel_p, 'sizeBytes': info.file_size, 'ext': ext, 'kind': 'nested_zip'})
                    continue
                if ext in ('.dbf', '.fpt', '.dbt', '.xlsx', '.xls', '.csv'):
                    os.makedirs(os.path.dirname(abs_p), exist_ok=True)
                    with zf.open(info, 'r') as src, open(abs_p, 'wb') as dst:
                        while True:
                            chunk = src.read(1024 * 1024)
                            if not chunk:
                                break
                            dst.write(chunk)
                manifest.append({'relativePath': rel_p, 'sizeBytes': info.file_size, 'ext': ext, 'kind': 'entry'})
            except Exception as exc:
                errors.append({'path': rel_p, 'reason': str(exc)})

process_zip(archive_path, '', 0)
with open(os.path.join(os.path.dirname(extract_dir), 'manifest.json'), 'w', encoding='utf-8') as mf:
    json.dump({'entries': manifest, 'errors': errors}, mf)
print(json.dumps({'totalEntries': len(manifest), 'errorCount': len(errors)}))
`;

  try {
    const { stdout } = await execFileAsync('python3', ['-c', pyExtractScript, archivePath, extractDir], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const summary = JSON.parse(stdout.trim() || '{}') as { totalEntries?: number; errorCount?: number };
    const manifestRaw = await fsp.readFile(path.join(session.dir, 'manifest.json'), 'utf8');
    const manifestJson = JSON.parse(manifestRaw) as {
      entries: Array<{ relativePath: string; sizeBytes: number; ext: string; kind: string }>;
      errors: Array<{ path: string; reason: string }>;
    };
    res.json({
      ok: true,
      sessionId: session.sessionId,
      archiveBytes: archiveStat.size,
      archiveSha256,
      totalEntries: summary.totalEntries || manifestJson.entries.length,
      errorCount: summary.errorCount || manifestJson.errors.length,
      entries: manifestJson.entries,
      errors: manifestJson.errors,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to extract staged ZIP archive.',
    });
  }
});

async function buildFolderSessionStatusSnapshot(sessionDir: string): Promise<FoxproFolderSessionMeta | null> {
  const metaPath = path.join(sessionDir, 'meta.json');
  if (!fs.existsSync(metaPath)) return null;
  const raw = await fsp.readFile(metaPath, 'utf8');
  const meta = JSON.parse(raw) as FoxproFolderSessionMeta;
  if (meta.type !== 'folder' || !meta.files) return null;
  const filesDir = path.join(sessionDir, 'files');

  let updated = false;
  for (const [key, item] of Object.entries(meta.files)) {
    const finalPath = resolveInsideDir(filesDir, item.relativePath);
    if (!finalPath) continue;
    const partPath = `${finalPath}.part`;
    if (fs.existsSync(finalPath)) {
      const st = await fsp.stat(finalPath);
      if (st.size === item.sizeBytes && item.verifiedSha256) {
        if (item.receivedBytes !== st.size || item.status !== 'verified') {
          item.receivedBytes = st.size;
          item.status = 'verified';
          meta.files[key] = item;
          updated = true;
        }
      } else if (item.receivedBytes !== st.size) {
        item.receivedBytes = st.size;
        meta.files[key] = item;
        updated = true;
      }
    } else if (fs.existsSync(partPath)) {
      const st = await fsp.stat(partPath);
      const nextStatus: FoxproFolderFileMeta['status'] = st.size > 0 ? 'uploading' : 'pending';
      if (item.receivedBytes !== st.size || item.status !== nextStatus) {
        item.receivedBytes = st.size;
        item.status = nextStatus;
        item.verifiedSha256 = false;
        meta.files[key] = item;
        updated = true;
      }
    } else if (item.sizeBytes > 0 && (item.receivedBytes !== 0 || item.verifiedSha256)) {
      item.receivedBytes = 0;
      item.verifiedSha256 = false;
      item.status = 'pending';
      meta.files[key] = item;
      updated = true;
    }
  }
  if (updated) {
    meta.updatedAt = Date.now();
    await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  }
  return meta;
}

app.post('/api/foxpro/folder-init', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }

  const body = (req.body || {}) as {
    sessionId?: string;
    rootFolderName?: string;
    files?: Array<{
      relativePath?: string;
      sizeBytes?: number;
      expectedSha256?: string;
      lastModified?: number;
    }>;
  };

  if (!Array.isArray(body.files) || body.files.length === 0) {
    res.status(400).json({ ok: false, error: 'Folder manifest must contain at least one file.' });
    return;
  }
  if (body.files.length > 25000) {
    res.status(400).json({ ok: false, error: 'Folder file count exceeds 25,000 safety limit.' });
    return;
  }

  const normalizedFilesMap: Record<string, FoxproFolderFileMeta> = {};
  const duplicateRelativePaths: Array<{
    relativePath: string;
    duplicateOf: string;
    sizeBytes: number;
  }> = [];
  let totalBytes = 0;

  for (const rawEntry of body.files) {
    const cleanRel = normalizeFoxproRelPath(rawEntry?.relativePath);
    if (!cleanRel) {
      res.status(400).json({
        ok: false,
        error: `Blocked invalid or unsafe relative path: "${String(rawEntry?.relativePath || '')}".`,
      });
      return;
    }
    const leafName = path.posix.basename(cleanRel);
    if (isUnsafeFoxproFileName(leafName)) {
      res.status(400).json({
        ok: false,
        error: `Blocked dangerous executable or script file in raw folder: "${cleanRel}".`,
      });
      return;
    }
    const sizeNum = Number(rawEntry?.sizeBytes ?? -1);
    if (!Number.isFinite(sizeNum) || sizeNum < 0 || sizeNum > MAX_FOXPRO_SINGLE_FILE_BYTES) {
      res.status(400).json({
        ok: false,
        error: `File "${cleanRel}" has invalid size or exceeds 512 MB per-file limit.`,
      });
      return;
    }

    const lowerKey = cleanRel.toLowerCase();
    if (normalizedFilesMap[lowerKey]) {
      duplicateRelativePaths.push({
        relativePath: cleanRel,
        duplicateOf: normalizedFilesMap[lowerKey].relativePath,
        sizeBytes: sizeNum,
      });
      continue;
    }

    totalBytes += sizeNum;
    if (totalBytes > MAX_FOXPRO_FOLDER_TOTAL_BYTES) {
      res.status(413).json({
        ok: false,
        error: 'Total folder size exceeds 2 GB raw staging limit.',
      });
      return;
    }

    const expectedSha =
      typeof rawEntry?.expectedSha256 === 'string' && /^[a-f0-9]{64}$/i.test(rawEntry.expectedSha256.trim())
        ? rawEntry.expectedSha256.trim().toLowerCase()
        : undefined;
    const ext = path.posix.extname(leafName).toLowerCase();

    normalizedFilesMap[lowerKey] = {
      relativePath: cleanRel,
      sizeBytes: sizeNum,
      receivedBytes: 0,
      ...(expectedSha ? { expectedSha256: expectedSha } : {}),
      verifiedSha256: false,
      status: 'pending',
      ...(Number.isFinite(Number(rawEntry?.lastModified))
        ? { lastModified: Number(rawEntry.lastModified) }
        : {}),
      ext,
    };
  }

  // Resume existing folder session if valid and still present on disk
  const requestedExisting = body.sessionId ? resolveFoxproSessionDir(body.sessionId) : null;
  if (requestedExisting && fs.existsSync(path.join(requestedExisting.dir, 'meta.json'))) {
    const result = await withFoxproSessionLock(requestedExisting.sessionId, async () => {
      const existingMeta = await buildFolderSessionStatusSnapshot(requestedExisting.dir);
      if (!existingMeta) return null;
      const filesDir = path.join(requestedExisting.dir, 'files');
      await fsp.mkdir(filesDir, { recursive: true });

      // Merge manifest carefully: keep verified/uploading progress for identical relativePath + sizeBytes
      const mergedMap: Record<string, FoxproFolderFileMeta> = {};
      for (const [key, incomingItem] of Object.entries(normalizedFilesMap)) {
        const prev = existingMeta.files[key];
        if (prev && prev.sizeBytes === incomingItem.sizeBytes) {
          if (
            incomingItem.expectedSha256 &&
            prev.actualSha256 &&
            incomingItem.expectedSha256 !== prev.actualSha256
          ) {
            // Source file changed on disk since pause: force re-upload of that file
            const finalPath = resolveInsideDir(filesDir, prev.relativePath);
            if (finalPath) {
              await fsp.rm(finalPath, { force: true }).catch(() => {});
              await fsp.rm(`${finalPath}.part`, { force: true }).catch(() => {});
            }
            mergedMap[key] = incomingItem;
          } else {
            mergedMap[key] = {
              ...prev,
              ...(incomingItem.expectedSha256 ? { expectedSha256: incomingItem.expectedSha256 } : {}),
            };
          }
        } else {
          mergedMap[key] = incomingItem;
        }
      }

      const emptySha = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
      for (const item of Object.values(mergedMap)) {
        if (item.sizeBytes === 0 && !item.verifiedSha256) {
          const finalPath = resolveInsideDir(filesDir, item.relativePath);
          if (finalPath) {
            await fsp.mkdir(path.dirname(finalPath), { recursive: true });
            await fsp.writeFile(finalPath, Buffer.alloc(0));
            item.receivedBytes = 0;
            item.actualSha256 = emptySha;
            item.expectedSha256 = item.expectedSha256 || emptySha;
            item.verifiedSha256 = item.expectedSha256 === emptySha;
            item.status = item.verifiedSha256 ? 'verified' : 'error';
          }
        }
      }

      const updatedMeta: FoxproFolderSessionMeta = {
        ...existingMeta,
        rootFolderName: String(body.rootFolderName || existingMeta.rootFolderName || 'FOXPRO_RAW_FOLDER'),
        totalFiles: Object.keys(mergedMap).length,
        totalBytes,
        duplicateRelativePaths,
        files: mergedMap,
        updatedAt: Date.now(),
      };
      await fsp.writeFile(
        path.join(requestedExisting.dir, 'meta.json'),
        JSON.stringify(updatedMeta, null, 2),
        'utf8'
      );
      return updatedMeta;
    });

    if (result) {
      const filesList = Object.values(result.files);
      const uploadedBytes = filesList.reduce((acc, f) => acc + (f.receivedBytes || 0), 0);
      const verifiedFiles = filesList.filter((f) => f.verifiedSha256).length;
      res.json({
        ok: true,
        resumed: true,
        sessionId: result.sessionId,
        rootFolderName: result.rootFolderName,
        maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
        totalFiles: result.totalFiles,
        totalBytes: result.totalBytes,
        uploadedBytes,
        verifiedFiles,
        duplicateRelativePaths: result.duplicateRelativePaths,
        files: filesList,
      });
      return;
    }
  }

  const sessionId = crypto.randomUUID().toLowerCase();
  const resolved = resolveFoxproSessionDir(sessionId);
  if (!resolved) {
    res.status(500).json({ ok: false, error: 'Failed to allocate staging session.' });
    return;
  }

  const filesDir = path.join(resolved.dir, 'files');
  await fsp.mkdir(filesDir, { recursive: true });

  const emptySha = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
  for (const item of Object.values(normalizedFilesMap)) {
    if (item.sizeBytes === 0) {
      const finalPath = resolveInsideDir(filesDir, item.relativePath);
      if (finalPath) {
        await fsp.mkdir(path.dirname(finalPath), { recursive: true });
        await fsp.writeFile(finalPath, Buffer.alloc(0));
        item.receivedBytes = 0;
        item.actualSha256 = emptySha;
        item.expectedSha256 = item.expectedSha256 || emptySha;
        item.verifiedSha256 = item.expectedSha256 === emptySha;
        item.status = item.verifiedSha256 ? 'verified' : 'error';
      }
    }
  }

  const meta: FoxproFolderSessionMeta = {
    type: 'folder',
    sessionId,
    rootFolderName: String(body.rootFolderName || 'FOXPRO_RAW_FOLDER').slice(0, 120),
    totalFiles: Object.keys(normalizedFilesMap).length,
    totalBytes,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    duplicateRelativePaths,
    files: normalizedFilesMap,
  };
  await fsp.writeFile(path.join(resolved.dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

  const filesList = Object.values(meta.files);
  res.json({
    ok: true,
    resumed: false,
    sessionId,
    rootFolderName: meta.rootFolderName,
    maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
    totalFiles: meta.totalFiles,
    totalBytes: meta.totalBytes,
    uploadedBytes: 0,
    verifiedFiles: filesList.filter((f) => f.verifiedSha256).length,
    duplicateRelativePaths,
    files: filesList,
  });
});

app.get('/api/foxpro/folder-status', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir(req.query.sessionId);
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }

  const meta = await withFoxproSessionLock(session.sessionId, () =>
    buildFolderSessionStatusSnapshot(session.dir)
  );
  if (!meta) {
    res.status(404).json({ ok: false, error: 'Folder upload session not found.' });
    return;
  }

  const filesList = Object.values(meta.files);
  const uploadedBytes = filesList.reduce((acc, f) => acc + (f.receivedBytes || 0), 0);
  const verifiedFiles = filesList.filter((f) => f.verifiedSha256).length;

  res.json({
    ok: true,
    sessionId: meta.sessionId,
    rootFolderName: meta.rootFolderName,
    maxChunkBytes: FOXPRO_FOLDER_CHUNK_BYTES,
    totalFiles: meta.totalFiles,
    totalBytes: meta.totalBytes,
    uploadedBytes,
    verifiedFiles,
    duplicateRelativePaths: meta.duplicateRelativePaths,
    files: filesList,
  });
});

app.post(
  '/api/foxpro/folder-chunk',
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  async (req, res) => {
    if (!isMasterAdminAuthorized(req)) {
      res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
      return;
    }

    const session = resolveFoxproSessionDir(req.query.sessionId);
    const cleanRel = normalizeFoxproRelPath(req.query.relPath);
    const offset = Number(req.query.offset ?? -1);
    const chunkShaHeader =
      typeof req.query.chunkSha256 === 'string' ? req.query.chunkSha256.trim().toLowerCase() : '';
    const fileShaHeader =
      typeof req.query.fileSha256 === 'string' ? req.query.fileSha256.trim().toLowerCase() : '';

    if (!session || !cleanRel || !Number.isInteger(offset) || offset < 0) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId, relPath, or chunk offset.' });
      return;
    }

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.byteLength === 0) {
      res.status(400).json({ ok: false, error: 'Empty chunk payload.' });
      return;
    }

    if (chunkShaHeader) {
      if (!/^[a-f0-9]{64}$/.test(chunkShaHeader)) {
        res.status(400).json({ ok: false, error: 'Invalid chunkSha256 format.' });
        return;
      }
      const actualChunkSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      if (actualChunkSha !== chunkShaHeader) {
        res.status(422).json({
          ok: false,
          error: `Chunk SHA-256 mismatch at offset ${offset} for ${cleanRel}.`,
        });
        return;
      }
    }

    if (fileShaHeader && !/^[a-f0-9]{64}$/.test(fileShaHeader)) {
      res.status(400).json({ ok: false, error: 'Invalid fileSha256 format.' });
      return;
    }

    const result = await withFoxproSessionLock(session.sessionId, async () => {
      const metaPath = path.join(session.dir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        return { status: 404, body: { ok: false, error: 'Folder upload session not found.' } };
      }
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as FoxproFolderSessionMeta;
      if (meta.type !== 'folder') {
        return { status: 400, body: { ok: false, error: 'Session is not a folder staging session.' } };
      }

      const lowerKey = cleanRel.toLowerCase();
      const item = meta.files[lowerKey];
      if (!item) {
        return {
          status: 404,
          body: { ok: false, error: `File "${cleanRel}" is not declared in session manifest.` },
        };
      }

      const filesDir = path.join(session.dir, 'files');
      const finalPath = resolveInsideDir(filesDir, item.relativePath);
      if (!finalPath) {
        return { status: 400, body: { ok: false, error: 'Unsafe destination path blocked.' } };
      }
      const partPath = `${finalPath}.part`;

      // Idempotent return if already completed & verified with matching SHA-256
      if (fs.existsSync(finalPath) && item.verifiedSha256) {
        const st = await fsp.stat(finalPath);
        if (st.size === item.sizeBytes) {
          if (!fileShaHeader || fileShaHeader === item.actualSha256) {
            return {
              status: 200,
              body: {
                ok: true,
                alreadyVerified: true,
                relPath: item.relativePath,
                receivedBytes: st.size,
                fileCompleted: true,
                actualSha256: item.actualSha256,
                verifiedSha256: true,
              },
            };
          }
        }
      }

      const currentSize = fs.existsSync(partPath) ? (await fsp.stat(partPath)).size : 0;
      if (offset !== currentSize) {
        return {
          status: 409,
          body: {
            ok: false,
            expectedOffset: currentSize,
            error: `Chunk offset mismatch for ${item.relativePath} (expected ${currentSize}, got ${offset}).`,
          },
        };
      }

      if (currentSize + buf.byteLength > item.sizeBytes) {
        return {
          status: 413,
          body: {
            ok: false,
            error: `Chunk exceeds declared size (${item.sizeBytes} bytes) for ${item.relativePath}.`,
          },
        };
      }

      await fsp.mkdir(path.dirname(partPath), { recursive: true });
      await fsp.appendFile(partPath, buf);
      const nextSize = currentSize + buf.byteLength;
      item.receivedBytes = nextSize;
      item.status = 'uploading';
      if (fileShaHeader) {
        item.expectedSha256 = fileShaHeader;
      }

      if (nextSize === item.sizeBytes) {
        const actualSha = await computeFileSha256Stream(partPath);
        if (item.expectedSha256 && actualSha !== item.expectedSha256) {
          // Delete corrupted assembly cleanly so retry can re-transfer the file from offset 0
          await fsp.rm(partPath, { force: true }).catch(() => {});
          item.receivedBytes = 0;
          item.actualSha256 = undefined;
          item.verifiedSha256 = false;
          item.status = 'error';
          item.errorMessage = `SHA-256 mismatch (expected ${item.expectedSha256}, got ${actualSha})`;
          meta.files[lowerKey] = item;
          meta.updatedAt = Date.now();
          await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
          return {
            status: 422,
            body: {
              ok: false,
              shaMismatch: true,
              expectedOffset: 0,
              error: `SHA-256 verification failed for ${item.relativePath}; staging file reset for retry.`,
            },
          };
        }

        await fsp.rename(partPath, finalPath);
        item.actualSha256 = actualSha;
        item.expectedSha256 = item.expectedSha256 || actualSha;
        item.verifiedSha256 = true;
        item.status = 'verified';
        item.errorMessage = undefined;
        meta.files[lowerKey] = item;
        meta.updatedAt = Date.now();
        await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
        return {
          status: 200,
          body: {
            ok: true,
            relPath: item.relativePath,
            receivedBytes: nextSize,
            fileCompleted: true,
            actualSha256: actualSha,
            verifiedSha256: true,
          },
        };
      }

      meta.files[lowerKey] = item;
      meta.updatedAt = Date.now();
      await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
      return {
        status: 200,
        body: {
          ok: true,
          relPath: item.relativePath,
          receivedBytes: nextSize,
          fileCompleted: false,
          verifiedSha256: false,
        },
      };
    });

    res.status(result.status).json(result.body);
  }
);

app.post('/api/foxpro/folder-finalize', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir((req.body || {}).sessionId);
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }

  const finalReport = await withFoxproSessionLock(session.sessionId, async () => {
    const meta = await buildFolderSessionStatusSnapshot(session.dir);
    if (!meta) return null;
    const filesDir = path.join(session.dir, 'files');

    const missingFiles: Array<{ relativePath: string; expectedBytes: number; reason: string }> = [];
    const incompleteFiles: Array<{
      relativePath: string;
      expectedBytes: number;
      actualBytes: number;
      reason: string;
    }> = [];
    const shaMismatchFiles: Array<{
      relativePath: string;
      expectedSha256: string;
      actualSha256: string;
    }> = [];
    const verifiedEntries: Array<{
      relativePath: string;
      sizeBytes: number;
      ext: string;
      sha256: string;
    }> = [];

    const shaGroups = new Map<string, string[]>();
    const allItems = Object.values(meta.files);
    const stagedByLowerRel = new Map<string, { item: FoxproFolderFileMeta; absPath: string }>();
    let totalVerifiedBytes = 0;

    for (const item of allItems) {
      const finalPath = resolveInsideDir(filesDir, item.relativePath);
      if (!finalPath) {
        missingFiles.push({
          relativePath: item.relativePath,
          expectedBytes: item.sizeBytes,
          reason: 'Unsafe or invalid relative path',
        });
        continue;
      }
      const partPath = `${finalPath}.part`;

      if (!fs.existsSync(finalPath)) {
        if (fs.existsSync(partPath)) {
          const pst = await fsp.stat(partPath);
          incompleteFiles.push({
            relativePath: item.relativePath,
            expectedBytes: item.sizeBytes,
            actualBytes: pst.size,
            reason: `Partial transfer (${pst.size} of ${item.sizeBytes} bytes uploaded)`,
          });
        } else {
          missingFiles.push({
            relativePath: item.relativePath,
            expectedBytes: item.sizeBytes,
            reason: 'Declared in folder manifest but missing from staged directory',
          });
        }
        continue;
      }

      const st = await fsp.stat(finalPath);
      if (st.size !== item.sizeBytes) {
        incompleteFiles.push({
          relativePath: item.relativePath,
          expectedBytes: item.sizeBytes,
          actualBytes: st.size,
          reason: `Size mismatch (expected ${item.sizeBytes} bytes, found ${st.size} bytes)`,
        });
        continue;
      }

      if (st.size === 0 && ['.dbf', '.fpt', '.dbt'].includes(item.ext)) {
        incompleteFiles.push({
          relativePath: item.relativePath,
          expectedBytes: item.sizeBytes,
          actualBytes: 0,
          reason: `Empty 0-byte ${item.ext.toUpperCase()} FoxPro file`,
        });
      }

      const diskSha = await computeFileSha256Stream(finalPath);
      if (item.expectedSha256 && diskSha !== item.expectedSha256) {
        shaMismatchFiles.push({
          relativePath: item.relativePath,
          expectedSha256: item.expectedSha256,
          actualSha256: diskSha,
        });
        continue;
      }

      item.actualSha256 = diskSha;
      item.verifiedSha256 = true;
      item.status = 'verified';
      totalVerifiedBytes += st.size;
      verifiedEntries.push({
        relativePath: item.relativePath,
        sizeBytes: st.size,
        ext: item.ext,
        sha256: diskSha,
      });
      stagedByLowerRel.set(item.relativePath.toLowerCase(), { item, absPath: finalPath });

      if (st.size > 0) {
        const list = shaGroups.get(diskSha) || [];
        list.push(item.relativePath);
        shaGroups.set(diskSha, list);
      }
    }

    const contentDuplicates: Array<{ sha256: string; paths: string[] }> = [];
    for (const [sha, paths] of shaGroups.entries()) {
      if (paths.length > 1) {
        contentDuplicates.push({ sha256: sha, paths });
      }
    }

    // Protect DBF <-> FPT / DBT relationships strictly read-only without modifying source bytes
    const memoPairingIssues: Array<{ kind: string; filePath: string; detail: string }> = [];
    const protectedMemoPairs: Array<{ dbfPath: string; memoPath: string; memoKind: 'fpt' | 'dbt' }> = [];
    const pairedMemoLowerPaths = new Set<string>();

    for (const [lowerRel, { item, absPath }] of stagedByLowerRel.entries()) {
      if (item.ext !== '.dbf') continue;
      const dbfInfo = await inspectDbfHeaderReadOnly(absPath);
      const dirPart = path.posix.dirname(lowerRel);
      const stem = path.posix.basename(lowerRel, '.dbf');
      const fptKey = dirPart === '.' ? `${stem}.fpt` : `${dirPart}/${stem}.fpt`;
      const dbtKey = dirPart === '.' ? `${stem}.dbt` : `${dirPart}/${stem}.dbt`;
      const companion = stagedByLowerRel.get(fptKey) || stagedByLowerRel.get(dbtKey);

      if (dbfInfo.hasMemoFlag) {
        if (!companion) {
          memoPairingIssues.push({
            kind: 'MISSING_MEMO_COMPANION',
            filePath: item.relativePath,
            detail: `DBF requires companion .FPT/.DBT memo file${dbfInfo.memoFields.length > 0 ? ` for [${dbfInfo.memoFields.join(', ')}]` : ''}, but none found in same folder.`,
          });
        } else {
          pairedMemoLowerPaths.add(companion.item.relativePath.toLowerCase());
          protectedMemoPairs.push({
            dbfPath: item.relativePath,
            memoPath: companion.item.relativePath,
            memoKind: companion.item.ext === '.dbt' ? 'dbt' : 'fpt',
          });
        }
      } else if (companion) {
        pairedMemoLowerPaths.add(companion.item.relativePath.toLowerCase());
        protectedMemoPairs.push({
          dbfPath: item.relativePath,
          memoPath: companion.item.relativePath,
          memoKind: companion.item.ext === '.dbt' ? 'dbt' : 'fpt',
        });
      }
    }

    for (const [lowerRel, { item }] of stagedByLowerRel.entries()) {
      if ((item.ext === '.fpt' || item.ext === '.dbt') && !pairedMemoLowerPaths.has(lowerRel)) {
        memoPairingIssues.push({
          kind: 'ORPHAN_MEMO_FILE',
          filePath: item.relativePath,
          detail: `Companion ${item.ext.toUpperCase()} memo file has no matching .DBF table in the same folder.`,
        });
      }
    }

    const complete =
      missingFiles.length === 0 &&
      incompleteFiles.length === 0 &&
      shaMismatchFiles.length === 0;

    return {
      ok: true,
      complete,
      sessionId: meta.sessionId,
      rootFolderName: meta.rootFolderName,
      totalDeclaredFiles: meta.totalFiles,
      verifiedFilesCount: verifiedEntries.length,
      totalDeclaredBytes: meta.totalBytes,
      totalVerifiedBytes,
      missingFiles,
      incompleteFiles,
      shaMismatchFiles,
      duplicateRelativePaths: meta.duplicateRelativePaths,
      contentDuplicates,
      memoPairingIssues,
      protectedMemoPairs,
      entries: verifiedEntries,
    };
  });

  if (!finalReport) {
    res.status(404).json({ ok: false, error: 'Folder upload session not found.' });
    return;
  }

  res.json(finalReport);
});

app.get('/api/foxpro/session-file', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir(req.query.sessionId);
  const relPath = String(req.query.relPath || '');
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }
  const extractDir = path.join(session.dir, 'extracted');
  const filesDir = path.join(session.dir, 'files');
  const resolvedExtract = resolveInsideDir(extractDir, relPath);
  const resolvedFolderFile = resolveInsideDir(filesDir, relPath);
  const targetFile =
    resolvedExtract && fs.existsSync(resolvedExtract)
      ? resolvedExtract
      : resolvedFolderFile && fs.existsSync(resolvedFolderFile)
      ? resolvedFolderFile
      : null;
  if (!targetFile) {
    res.status(404).json({ ok: false, error: 'Staged file not found in session.' });
    return;
  }
  res.sendFile(targetFile);
});

app.post('/api/foxpro/cleanup-session', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const session = resolveFoxproSessionDir((req.body || {}).sessionId);
  if (!session) {
    res.status(400).json({ ok: false, error: 'Invalid upload sessionId.' });
    return;
  }
  await fsp.rm(session.dir, { recursive: true, force: true });
  res.json({ ok: true });
});

app.post('/api/foxpro/save-scan-report', async (req, res) => {
  if (!isMasterAdminAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'Master Admin authorization required.' });
    return;
  }
  const { markdown, reportJson } = (req.body || {}) as { markdown?: string; reportJson?: unknown };
  if (typeof markdown !== 'string' || !markdown.trim()) {
    res.status(400).json({ ok: false, error: 'Markdown report content is required.' });
    return;
  }
  await fsp.mkdir(FOXPRO_REPORT_DIR, { recursive: true });
  const mdPath = path.join(FOXPRO_REPORT_DIR, 'FOXPRO_FULL_SCAN_REPORT.md');
  await fsp.writeFile(mdPath, markdown, 'utf8');
  if (reportJson && typeof reportJson === 'object') {
    const jsonPath = path.join(FOXPRO_REPORT_DIR, 'FOXPRO_FULL_SCAN_REPORT.json');
    await fsp.writeFile(jsonPath, JSON.stringify(reportJson, null, 2), 'utf8');
  }
  res.json({ ok: true, savedPath: 'tmp/foxpro-scan-report/FOXPRO_FULL_SCAN_REPORT.md' });
});

function maskKeyHint(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 5)}...${clean.slice(-4)}`;
}

interface CachedGeminiModelSelection {
  selectedModel: string;
  source: 'list-models-api' | 'baseline-fallback';
  fetchedAt: number;
  expiresAt: number;
  candidateModels: string[];
  lastError: string | null;
}

let cachedGeminiModel: CachedGeminiModelSelection = {
  selectedModel: BASELINE_GEMINI_MODEL,
  source: 'baseline-fallback',
  fetchedAt: 0,
  expiresAt: 0,
  candidateModels: [BASELINE_GEMINI_MODEL],
  lastError: null,
};

let lastProviderRuntimeInfo: {
  provider: 'gemini' | 'openai' | 'anthropic' | 'manual';
  model: string;
  usedAt: number;
} = {
  provider: 'gemini',
  model: BASELINE_GEMINI_MODEL,
  usedAt: 0,
};

function isForbiddenOrSpecializedGeminiModel(shortName: string): boolean {
  const lower = shortName.toLowerCase();
  if (!lower.startsWith('gemini-')) return true;
  // Never select deprecated or legacy models
  if (/^gemini-(1\.0|1\.5|2\.0|pro(?:-vision)?$)/.test(lower)) return true;
  // Skip audio/TTS/image-only/video/world/embedding/specialized agent models
  if (
    /(embedding|aqa|tts|native-audio|transcribe|imagen|veo|lyria|genie|robotics|computer-use|deep-research|decision|customtools|live|nano-banana|-image(?:-|$)|-lite(?:-|$))/i.test(
      lower
    )
  ) {
    return true;
  }
  return false;
}

function scoreGeminiCandidate(shortName: string): number {
  const lower = shortName.toLowerCase();
  const genMatch = lower.match(/^gemini-(\d+)(?:\.(\d+))?/);
  const major = genMatch ? Number(genMatch[1]) : 0;
  const minor = genMatch && genMatch[2] ? Number(genMatch[2]) : 0;
  let score = major * 1000 + minor * 100;

  if (lower.includes('hydrogen')) score += 45;
  else if (lower.includes('flash')) score += 40;
  else if (lower.includes('pro')) score += 35;
  else score += 20;

  // Prefer general production aliases over preview/exp snapshots within same generation
  if (/(preview|exp|experimental)/.test(lower)) score -= 12;
  if (lower === BASELINE_GEMINI_MODEL) score += 25;
  return score;
}

async function resolveBestActiveGeminiModel(forceRefresh = false): Promise<CachedGeminiModelSelection> {
  const now = Date.now();
  if (!forceRefresh && cachedGeminiModel.expiresAt > now && cachedGeminiModel.selectedModel) {
    return cachedGeminiModel;
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    cachedGeminiModel = {
      selectedModel: BASELINE_GEMINI_MODEL,
      source: 'baseline-fallback',
      fetchedAt: now,
      expiresAt: now + MODEL_CACHE_TTL_MS,
      candidateModels: [BASELINE_GEMINI_MODEL],
      lastError: 'GEMINI_API_KEY not configured; using baseline default.',
    };
    return cachedGeminiModel;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(
      apiKey
    )}`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'aistudio-build' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`ListModels HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as {
      models?: Array<{
        name?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const candidates = (body.models || [])
      .filter(
        (m) =>
          typeof m.name === 'string' &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
      )
      .map((m) => String(m.name).replace(/^models\//, '').trim())
      .filter((name) => name.length > 0 && !isForbiddenOrSpecializedGeminiModel(name));

    candidates.sort((a, b) => scoreGeminiCandidate(b) - scoreGeminiCandidate(a));
    const chosen = candidates[0] || BASELINE_GEMINI_MODEL;

    cachedGeminiModel = {
      selectedModel: chosen,
      source: candidates.length > 0 ? 'list-models-api' : 'baseline-fallback',
      fetchedAt: now,
      expiresAt: now + MODEL_CACHE_TTL_MS,
      candidateModels: candidates.length > 0 ? candidates.slice(0, 8) : [BASELINE_GEMINI_MODEL],
      lastError: null,
    };
    return cachedGeminiModel;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'ListModels lookup failed';
    cachedGeminiModel = {
      selectedModel: BASELINE_GEMINI_MODEL,
      source: 'baseline-fallback',
      fetchedAt: now,
      expiresAt: now + 15 * 60 * 1000, // Retry sooner on transient network error
      candidateModels: [BASELINE_GEMINI_MODEL],
      lastError: errMsg,
    };
    return cachedGeminiModel;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractJsonTextSafely(rawText: string): string {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed || '{}';
}

function getEffectiveOpenAiKey(): { key: string; source: 'admin' | 'env' | 'none' } {
  if (serverAiConfig.openaiApiKey) return { key: serverAiConfig.openaiApiKey, source: 'admin' };
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim()) {
    return { key: process.env.OPENAI_API_KEY.trim(), source: 'env' };
  }
  return { key: '', source: 'none' };
}

function getEffectiveAnthropicKey(): { key: string; source: 'admin' | 'env' | 'none' } {
  if (serverAiConfig.anthropicApiKey) return { key: serverAiConfig.anthropicApiKey, source: 'admin' };
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim()) {
    return { key: process.env.ANTHROPIC_API_KEY.trim(), source: 'env' };
  }
  return { key: '', source: 'none' };
}

async function callOpenAiFallback(params: {
  promptText: string;
  systemInstruction?: string;
  imageBase64?: string;
  mimeType?: string;
  jsonMode?: boolean;
}): Promise<{ model: string; text: string }> {
  const { key } = getEffectiveOpenAiKey();
  if (!key) throw new Error('OpenAI key not configured');
  const model = serverAiConfig.openaiModel || 'gpt-4o-mini';

  const userContent: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [{ type: 'text', text: params.promptText }];

  if (params.imageBase64 && params.mimeType) {
    userContent.unshift({
      type: 'image_url',
      image_url: { url: `data:${params.mimeType};base64,${params.imageBase64}` },
    });
  }

  const messages: Array<{ role: 'system' | 'user'; content: unknown }> = [];
  if (params.systemInstruction) {
    messages.push({ role: 'system', content: params.systemInstruction });
  } else if (params.jsonMode) {
    messages.push({
      role: 'system',
      content: 'Respond strictly with a single valid JSON object matching the requested fields.',
    });
  }
  messages.push({ role: 'user', content: userContent });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages,
        ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`OpenAI HTTP ${resp.status}: ${errBody.slice(0, 160)}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content || '';
    if (!text.trim()) throw new Error('OpenAI returned empty response');
    return { model, text };
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropicFallback(params: {
  promptText: string;
  systemInstruction?: string;
  imageBase64?: string;
  mimeType?: string;
  jsonMode?: boolean;
}): Promise<{ model: string; text: string }> {
  const { key } = getEffectiveAnthropicKey();
  if (!key) throw new Error('Anthropic key not configured');
  const model = serverAiConfig.anthropicModel || 'claude-sonnet-4-20250514';

  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  > = [];

  if (params.imageBase64 && params.mimeType) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: params.mimeType,
        data: params.imageBase64,
      },
    });
  }
  content.push({ type: 'text', text: params.promptText });

  const systemPrompt = [
    params.systemInstruction || '',
    params.jsonMode ? 'Return ONLY a valid raw JSON object without markdown fences or prose.' : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: [{ role: 'user', content }],
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Anthropic HTTP ${resp.status}: ${errBody.slice(0, 160)}`);
    }
    const data = (await resp.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (data.content || [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!text) throw new Error('Anthropic returned empty response');
    return { model, text };
  } finally {
    clearTimeout(timer);
  }
}

async function runAutonomousAiTask(params: {
  promptText: string;
  systemInstruction?: string;
  imageBase64?: string;
  mimeType?: string;
  jsonMode?: boolean;
  responseSchema?: Record<string, unknown>;
  thinkingHigh?: boolean;
  thinkingLow?: boolean;
}): Promise<{
  ok: boolean;
  provider: 'gemini' | 'openai' | 'anthropic' | 'manual';
  model: string;
  text: string;
  offlineFallback?: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];

  // 1. Primary: Autonomous Gemini Engine (ListModels 24h cache)
  if ((process.env.GEMINI_API_KEY || '').trim()) {
    try {
      let resolved = await resolveBestActiveGeminiModel(false);
      const ai = getGeminiClient();
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (params.imageBase64 && params.mimeType) {
        parts.push({ inlineData: { mimeType: params.mimeType, data: params.imageBase64 } });
      }
      parts.push({ text: params.promptText });

      const invokeGemini = async (modelId: string, omitThinking = false) => {
        const config: Record<string, unknown> = {};
        if (!omitThinking) {
          if (params.thinkingHigh) {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
          } else if (params.thinkingLow) {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
          }
        }
        if (params.systemInstruction) {
          config.systemInstruction = params.systemInstruction;
        }
        if (params.jsonMode) {
          config.responseMimeType = 'application/json';
          if (params.responseSchema) {
            config.responseSchema = params.responseSchema;
          }
        }
        return ai.models.generateContent({
          model: modelId,
          contents: parts.length === 1 && !params.imageBase64 ? params.promptText : { parts },
          config,
        });
      };

      let response;
      try {
        response = await invokeGemini(resolved.selectedModel, false);
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        if (/400|invalid|thinking/i.test(msg) && (params.thinkingHigh || params.thinkingLow)) {
          response = await invokeGemini(resolved.selectedModel, true);
        } else if (/404|not found|unsupported/i.test(msg)) {
          resolved = await resolveBestActiveGeminiModel(true);
          response = await invokeGemini(resolved.selectedModel, false);
        } else {
          throw firstErr;
        }
      }

      const text = (response.text ?? '').trim();
      if (text) {
        lastProviderRuntimeInfo = {
          provider: 'gemini',
          model: resolved.selectedModel,
          usedAt: Date.now(),
        };
        return {
          ok: true,
          provider: 'gemini',
          model: resolved.selectedModel,
          text: params.jsonMode ? extractJsonTextSafely(text) : text,
          warnings,
        };
      }
    } catch (err) {
      warnings.push(`Gemini unavailable: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  } else {
    warnings.push('GEMINI_API_KEY not configured on server.');
  }

  // 2. Fallback 1: OpenAI (ChatGPT)
  if (getEffectiveOpenAiKey().key) {
    try {
      const res = await callOpenAiFallback({
        promptText: params.promptText,
        systemInstruction: params.systemInstruction,
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        jsonMode: params.jsonMode,
      });
      lastProviderRuntimeInfo = {
        provider: 'openai',
        model: res.model,
        usedAt: Date.now(),
      };
      return {
        ok: true,
        provider: 'openai',
        model: res.model,
        text: params.jsonMode ? extractJsonTextSafely(res.text) : res.text,
        warnings,
      };
    } catch (err) {
      warnings.push(`OpenAI fallback failed: ${err instanceof Error ? err.message : 'Error'}`);
    }
  }

  // 3. Fallback 2: Anthropic (Claude)
  if (getEffectiveAnthropicKey().key) {
    try {
      const res = await callAnthropicFallback({
        promptText: params.promptText,
        systemInstruction: params.systemInstruction,
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        jsonMode: params.jsonMode,
      });
      lastProviderRuntimeInfo = {
        provider: 'anthropic',
        model: res.model,
        usedAt: Date.now(),
      };
      return {
        ok: true,
        provider: 'anthropic',
        model: res.model,
        text: params.jsonMode ? extractJsonTextSafely(res.text) : res.text,
        warnings,
      };
    } catch (err) {
      warnings.push(`Anthropic fallback failed: ${err instanceof Error ? err.message : 'Error'}`);
    }
  }

  // 4. Fallback 3: 100% Graceful Offline / Manual Mode
  lastProviderRuntimeInfo = {
    provider: 'manual',
    model: 'offline-manual',
    usedAt: Date.now(),
  };
  return {
    ok: false,
    provider: 'manual',
    model: 'offline-manual',
    text: '',
    offlineFallback: true,
    warnings,
  };
}

function buildPublicAiStatus() {
  const openAi = getEffectiveOpenAiKey();
  const anthropic = getEffectiveAnthropicKey();
  return {
    ok: true,
    geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    activeGeminiModel: cachedGeminiModel.selectedModel,
    geminiModelSource: cachedGeminiModel.source,
    geminiFetchedAt: cachedGeminiModel.fetchedAt || null,
    geminiCacheExpiresAt: cachedGeminiModel.expiresAt || null,
    candidateModels: cachedGeminiModel.candidateModels,
    geminiListError: cachedGeminiModel.lastError,
    openaiConfigured: Boolean(openAi.key),
    openaiHint: maskKeyHint(openAi.key),
    openaiSource: openAi.source,
    openaiModel: serverAiConfig.openaiModel,
    anthropicConfigured: Boolean(anthropic.key),
    anthropicHint: maskKeyHint(anthropic.key),
    anthropicSource: anthropic.source,
    anthropicModel: serverAiConfig.anthropicModel,
    lastProviderUsed: lastProviderRuntimeInfo.provider,
    lastModelUsed: lastProviderRuntimeInfo.model,
    lastUsedAt: lastProviderRuntimeInfo.usedAt || null,
  };
}

app.get('/api/ai/status', async (req, res) => {
  const authCtx = requireErpAuth(req, res);
  if (!authCtx) return;
  res.setHeader('Cache-Control', 'no-store');
  if (cachedGeminiModel.fetchedAt === 0 && (process.env.GEMINI_API_KEY || '').trim()) {
    await resolveBestActiveGeminiModel(false);
  }
  res.json(buildPublicAiStatus());
});

app.post('/api/ai/refresh-models', async (req, res) => {
  const { adminPassword } = (req.body || {}) as { adminPassword?: string };
  if (!isMasterAdminAuthorized(req, adminPassword)) {
    res.status(403).json({ error: 'Master Admin authorization required to refresh AI model cache.' });
    return;
  }
  await resolveBestActiveGeminiModel(true);
  res.json(buildPublicAiStatus());
});

app.post('/api/ai/fallback-config', async (req, res) => {
  const {
    adminPassword,
    openaiApiKey,
    openaiModel,
    anthropicApiKey,
    anthropicModel,
    clearOpenAi,
    clearAnthropic,
  } = (req.body || {}) as {
    adminPassword?: string;
    openaiApiKey?: string;
    openaiModel?: string;
    anthropicApiKey?: string;
    anthropicModel?: string;
    clearOpenAi?: boolean;
    clearAnthropic?: boolean;
  };

  if (!isMasterAdminAuthorized(req, adminPassword)) {
    res.status(403).json({
      error: 'Master Admin authorization required. Enter current Master Admin Password or re-sign in as Master Admin.',
    });
    return;
  }

  const next: ServerAiFallbackConfig = {
    ...serverAiConfig,
    openaiApiKey: clearOpenAi
      ? ''
      : typeof openaiApiKey === 'string' && openaiApiKey.trim()
      ? openaiApiKey.trim()
      : serverAiConfig.openaiApiKey,
    openaiModel:
      typeof openaiModel === 'string' && openaiModel.trim()
        ? openaiModel.trim()
        : serverAiConfig.openaiModel,
    anthropicApiKey: clearAnthropic
      ? ''
      : typeof anthropicApiKey === 'string' && anthropicApiKey.trim()
      ? anthropicApiKey.trim()
      : serverAiConfig.anthropicApiKey,
    anthropicModel:
      typeof anthropicModel === 'string' && anthropicModel.trim()
        ? anthropicModel.trim()
        : serverAiConfig.anthropicModel,
    updatedAt: Date.now(),
  };

  await saveServerAiConfig(next);
  res.json(buildPublicAiStatus());
});

app.post('/api/gemini/ocr-lr', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { imageBase64, mimeType, tesseractText } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      tesseractText?: string;
    };

    if (!imageBase64 && !tesseractText) {
      res.status(400).json({ error: 'Provide an LR image or OCR text to analyze.' });
      return;
    }

    const aiRes = await runAutonomousAiTask({
      imageBase64,
      mimeType,
      jsonMode: true,
      thinkingHigh: true,
      promptText: [
        'You are an expert Indian road transport Consignment Note (LR / Bilty) extraction engine for Dolphin Road Carrier.',
        'If the photo is slightly tilted or rotated, read it accurately regardless of orientation.',
        'Extract all handwritten and printed fields carefully into JSON:',
        '- cnNo, cnDate (YYYY-MM-DD), consignorName, consignorAddress, consignorGstin, consigneeName, consigneeAddress, consigneeGstin',
        '- packages, packageMode (NOS, BOXES, BAGS, ROLLS, DRUMS, LOOSE, MULTI), particulars, goodsRemarks',
        '- nettWeight, grossWeight, chargedWeight, rateType (Fixed / Per MT / Per Kg / Per Package), fixedOrWeightRate, totalFreight',
        '- gstPaidByCode (R = Consignor, E = Consignee, T = Transporter), stockTransfer (boolean)',
        '- truckNo, vehicleNo (normalized uppercase without spaces e.g. WB51B0800), fromCity, toCity',
        '- ewayBillNo, ewayBillDate, ewayBillValidUpto, extraEwayBills ([{no,date,validUpto}]), taxInvNo, taxInvDate, extraTaxInvoices ([{no,date,amount}])',
        '- valueOfGoods, ownerName, driverName, driverDlNo, isCrossBorder (boolean), destinationCountry, missingOrUnclearFields (string[]), confidenceNote',
        '- Detect Cross-Border destination (Bangladesh / Petrapole / Benapole / Dhaka, Nepal / Raxaul / Birgunj / Sonauli / Kathmandu, Bhutan / Jaigaon / Phuentsholing). If cross-border, always extract handwritten Total Freight; if domestic and no freight is printed/written, return totalFreight as 0 and list Total Freight in missingOrUnclearFields.',
        '- Normalize all dates strictly to YYYY-MM-DD.',
        tesseractText ? `Tesseract OCR raw text hint:\n${tesseractText}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          cnNo: { type: Type.STRING, description: 'Consignment Note / LR number e.g. KOL-146/26-27' },
          cnDate: { type: Type.STRING, description: 'CN Date in YYYY-MM-DD format' },
          consignorName: { type: Type.STRING },
          consignorAddress: { type: Type.STRING },
          consignorGstin: { type: Type.STRING },
          consigneeName: { type: Type.STRING },
          consigneeAddress: { type: Type.STRING },
          consigneeGstin: { type: Type.STRING },
          packages: { type: Type.STRING },
          packageMode: { type: Type.STRING },
          particulars: { type: Type.STRING },
          goodsRemarks: { type: Type.STRING },
          nettWeight: { type: Type.NUMBER },
          grossWeight: { type: Type.NUMBER },
          chargedWeight: { type: Type.NUMBER },
          rateType: { type: Type.STRING, description: 'Fixed / Per MT / Per Kg / Per Package' },
          fixedOrWeightRate: { type: Type.NUMBER },
          totalFreight: { type: Type.NUMBER },
          gstPaidByCode: { type: Type.STRING, description: 'R, E, or T if ticked' },
          stockTransfer: { type: Type.BOOLEAN },
          truckNo: { type: Type.STRING },
          vehicleNo: { type: Type.STRING },
          fromCity: { type: Type.STRING },
          toCity: { type: Type.STRING },
          ewayBillNo: { type: Type.STRING },
          ewayBillDate: { type: Type.STRING },
          ewayBillValidUpto: { type: Type.STRING },
          extraEwayBills: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                no: { type: Type.STRING },
                date: { type: Type.STRING },
                validUpto: { type: Type.STRING },
              },
            },
          },
          taxInvNo: { type: Type.STRING },
          taxInvDate: { type: Type.STRING },
          extraTaxInvoices: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                no: { type: Type.STRING },
                date: { type: Type.STRING },
                amount: { type: Type.NUMBER },
              },
            },
          },
          valueOfGoods: { type: Type.NUMBER },
          ownerName: { type: Type.STRING },
          driverName: { type: Type.STRING },
          driverDlNo: { type: Type.STRING },
          isCrossBorder: { type: Type.BOOLEAN },
          destinationCountry: { type: Type.STRING },
          missingOrUnclearFields: { type: Type.ARRAY, items: { type: Type.STRING } },
          confidenceNote: { type: Type.STRING, description: 'Brief note on extracted fields or unclear handwriting' },
        },
      },
    });

    if (aiRes.offlineFallback) {
      res.json({
        ok: false,
        offlineFallback: true,
        provider: 'manual',
        warnings: aiRes.warnings,
      });
      return;
    }

    const parsed = JSON.parse(aiRes.text || '{}');
    res.json({ data: parsed, provider: aiRes.provider, model: aiRes.model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to parse LR document';
    console.error('OCR LR warning:', message);
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

app.post('/api/gemini/ocr-pod', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { imageBase64, mimeType, tesseractText } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      tesseractText?: string;
    };

    if (!imageBase64 && !tesseractText) {
      res.status(400).json({ error: 'Provide a POD scan image or text.' });
      return;
    }

    const aiRes = await runAutonomousAiTask({
      imageBase64,
      mimeType,
      jsonMode: true,
      thinkingHigh: true,
      promptText: [
        'Inspect this Proof of Delivery (POD / Received Challan) scan for a freight truck consignment regardless of photo angle/orientation.',
        'Return JSON with fields:',
        '1. signedDetected (boolean): Whether a receiver signature or rubber stamp is visible.',
        '2. podDate (string YYYY-MM-DD): Received Challan Date.',
        '3. cnNo, truckNo.',
        '4. shortageBreakageLeakageDetected (boolean), shortageBreakageReason, podRemarks, remarks.',
        '5. missingOrUnclearFields (string[]).',
        tesseractText ? `Tesseract OCR text:\n${tesseractText}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          signedDetected: { type: Type.BOOLEAN },
          podDate: { type: Type.STRING },
          cnNo: { type: Type.STRING },
          truckNo: { type: Type.STRING },
          shortageBreakageLeakageDetected: { type: Type.BOOLEAN },
          shortageBreakageReason: { type: Type.STRING },
          podRemarks: { type: Type.STRING },
          remarks: { type: Type.STRING },
          missingOrUnclearFields: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
    });

    if (aiRes.offlineFallback) {
      res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: aiRes.warnings });
      return;
    }

    const parsed = JSON.parse(aiRes.text || '{}');
    res.json({ data: parsed, provider: aiRes.provider, model: aiRes.model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to verify POD scan';
    console.error('OCR POD warning:', message);
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

app.post('/api/gemini/mis-advice', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { query, summaryData } = req.body as {
      query?: string;
      summaryData?: unknown;
    };

    if (!query || !query.trim()) {
      res.status(400).json({ error: 'Query is required.' });
      return;
    }

    const aiRes = await runAutonomousAiTask({
      thinkingHigh: true,
      jsonMode: false,
      systemInstruction:
        'You are the Senior Chartered Accountant & Logistics MIS Advisor for Dolphin Road Carrier (Kolkata, PAN DOTPS3540M, GSTIN 19DOTPS3540M1ZZ). Provide concise, actionable, tabular/bulleted answers grounded strictly in the provided ERP financial metrics, Indian GST GTA Reverse Charge (RCM 5% vs FCM 12%), Section 194C TDS rules, party payment aging, lorry profitability, and POD lock status.',
      promptText: `Financial & Fleet Context (Dolphin Road Carrier, Kolkata):\n${JSON.stringify(
        summaryData ?? {},
        null,
        2
      )}\n\nUser Question:\n${query}`,
    });

    if (aiRes.offlineFallback) {
      res.json({
        ok: false,
        offlineFallback: true,
        provider: 'manual',
        warnings: aiRes.warnings,
      });
      return;
    }

    res.json({
      ok: true,
      answer: aiRes.text || 'No analysis returned.',
      provider: aiRes.provider,
      model: aiRes.model,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to run MIS analysis';
    console.error('MIS Advice warning:', message);
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

app.post('/api/gemini/system-doctor', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { divisionMetrics, formulaFixesApplied, remainingAnomalies, runtimeErrors, activeFy } = req.body as {
      divisionMetrics?: Record<string, unknown>;
      formulaFixesApplied?: string[];
      remainingAnomalies?: string[];
      runtimeErrors?: Array<{ message?: string; source?: string; at?: number }>;
      activeFy?: string;
    };

    const aiRes = await runAutonomousAiTask({
      jsonMode: true,
      thinkingHigh: true,
      promptText: [
        `Dolphin Road Carriers ERP — System Doctor Diagnostic Context (${activeFy || 'FY 2026-27'}):`,
        `Division Metrics:\n${JSON.stringify(divisionMetrics ?? {}, null, 2)}`,
        `Deterministic Formula Repairs Applied:\n${JSON.stringify(formulaFixesApplied ?? [], null, 2)}`,
        `Remaining Accounting / Data Anomalies:\n${JSON.stringify(remainingAnomalies ?? [], null, 2)}`,
        `Captured Runtime Client Errors:\n${JSON.stringify((runtimeErrors ?? []).slice(-20), null, 2)}`,
        'Return a structured bilingual English + Bengali (বাংলা) system health audit JSON with healthScore, statusLabel, summaryEn, summaryBn, fixesAppliedEn, fixesAppliedBn, recommendationsEn, recommendationsBn.',
      ].join('\n\n'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          healthScore: { type: Type.NUMBER, description: '0 to 100 overall ERP integrity score' },
          statusLabel: { type: Type.STRING, description: 'e.g. 100% Error-Free | Auto-Healed | Attention Needed' },
          summaryEn: { type: Type.STRING },
          summaryBn: { type: Type.STRING },
          fixesAppliedEn: { type: Type.ARRAY, items: { type: Type.STRING } },
          fixesAppliedBn: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendationsEn: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendationsBn: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          'healthScore',
          'statusLabel',
          'summaryEn',
          'summaryBn',
          'fixesAppliedEn',
          'fixesAppliedBn',
          'recommendationsEn',
          'recommendationsBn',
        ],
      },
    });

    if (aiRes.offlineFallback) {
      res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: aiRes.warnings });
      return;
    }

    const parsed = JSON.parse(aiRes.text || '{}');
    res.json({ data: parsed, provider: aiRes.provider, model: aiRes.model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to run System Doctor';
    console.error('System Doctor warning:', message);
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

app.post('/api/gemini/ocr-kyc', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { imageBase64, mimeType, entityRole, tesseractText } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      entityRole?: string;
      tesseractText?: string;
    };

    if (!imageBase64 && !tesseractText) {
      res.status(400).json({ error: 'Provide a KYC document image or OCR text.' });
      return;
    }

    const aiRes = await runAutonomousAiTask({
      imageBase64,
      mimeType,
      jsonMode: true,
      thinkingHigh: true,
      promptText: [
        `Extract Indian Transport KYC & Compliance JSON fields for entity role: ${entityRole || 'Driver/Broker/Owner/Vehicle'}.`,
        'Document may be Driving License (DL), Aadhaar Card, PAN Card, GST Certificate, Trade License, Truck RC Book, Insurance Policy, Permit, Fitness, Road Tax, PUC, or Bank Passbook/Cancelled Cheque.',
        'Normalize all dates strictly to YYYY-MM-DD, truckNo uppercase without spaces (e.g. WB51B0800), PAN 10-char uppercase, GSTIN 15-char uppercase, IFSC 11-char uppercase, Aadhaar 12 digits.',
        tesseractText ? `Tesseract OCR text hint:\n${tesseractText}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          phone: { type: Type.STRING },
          address: { type: Type.STRING },
          pinCode: { type: Type.STRING },
          panNo: { type: Type.STRING },
          gstin: { type: Type.STRING },
          aadhaarNo: { type: Type.STRING },
          dlNo: { type: Type.STRING },
          dlExpiry: { type: Type.STRING },
          tradeLicenseNo: { type: Type.STRING },
          bankName: { type: Type.STRING },
          bankAccountNo: { type: Type.STRING },
          bankIfsc: { type: Type.STRING },
          truckNo: { type: Type.STRING },
          engineNo: { type: Type.STRING },
          chassisNo: { type: Type.STRING },
          ownerName: { type: Type.STRING },
          fitnessExpiry: { type: Type.STRING },
          insuranceExpiry: { type: Type.STRING },
          permitExpiry: { type: Type.STRING },
          roadTaxExpiry: { type: Type.STRING },
          pucExpiry: { type: Type.STRING },
        },
      },
    });

    if (aiRes.offlineFallback) {
      res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: aiRes.warnings });
      return;
    }

    const parsed = JSON.parse(aiRes.text || '{}');
    res.json({ data: parsed, provider: aiRes.provider, model: aiRes.model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to parse KYC document';
    console.error('OCR KYC warning:', message);
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

app.post('/api/ai/voice-route', async (req, res) => {
  if (!requireErpAuth(req, res)) return;
  try {
    const { transcript, lang, activeTab, activeBusinessMode, knownParties, knownTrucks } = (req.body || {}) as {
      transcript?: string;
      lang?: 'en' | 'bn';
      activeTab?: string;
      activeBusinessMode?: string;
      knownParties?: string[];
      knownTrucks?: string[];
    };

    const cleanTranscript = String(transcript || '').trim();
    if (!cleanTranscript) {
      res.status(400).json({ error: 'Voice transcript is required.' });
      return;
    }

    const partyHint = Array.isArray(knownParties) ? knownParties.slice(0, 80).join(', ') : '';
    const truckHint = Array.isArray(knownTrucks) ? knownTrucks.slice(0, 40).join(', ') : '';

    const aiRes = await runAutonomousAiTask({
      jsonMode: true,
      thinkingLow: true,
      systemInstruction:
        'You are the Universal Bilingual Voice Command Router for Dolphin Road Carriers Transport ERP (English & Bengali / বাংলা). Convert any natural spoken transport ERP instruction into an exact structured JSON action covering navigation, form auto-fill, ledger lookup, bill/CN viewing or printing, balance sheet, lorry hire, 194C declaration, error cleaner, or Google Drive backup.',
      promptText: [
        `Spoken Command (${lang === 'bn' ? 'Bengali/Banglish/English' : 'English/Banglish/Bengali'}): "${cleanTranscript}"`,
        `Current Screen: ${activeTab || 'dashboard'} | Active Division: ${activeBusinessMode || 'FTL'}`,
        partyHint ? `Known Parties: ${partyHint}` : '',
        truckHint ? `Known Vehicles: ${truckHint}` : '',
        'Module Mapping Rules:',
        '- "বিল বানাও [Party]" / "create bill" / "tax invoice" -> actionType="create_bill", targetTab="billing", targetSubTab="invoice", targetDocKind="Tax Invoice"',
        '- "সিএন বানাও [Details]" / "বিল্টি বানাও" / "create bilty/lr/cn" -> actionType="create_cn", targetTab="allInOne"',
        '- "[Party]-র লেজার বার করো" / "show [Party] ledger/hisab" -> actionType="open_ledger", targetTab="roleLedgers", targetSubTab="party", partyName=<matched party>',
        '- "[Bill/CN No] দেখাও বা প্রিন্ট করো" / "show/print bill/cn [no]" -> actionType="view_or_print_doc", docNo=<number or full code>, printImmediately=(true if print/ছাপাও/প্রিন্ট requested)',
        '- "ব্যালেন্স শিট দেখাও" / "balance sheet" / "profit and loss" / "trial balance" -> actionType="balance_sheet", targetTab="mis", targetSubTab="balanceSheet" (or incomeExp / trialBalance)',
        '- "লরি হায়ার এন্ট্রি করো" / "lorry hire" / "challan" -> actionType="lorry_hire", targetTab="lorryHire"',
        '- "ডিক্লারেশন বানাও" / "194c declaration" -> actionType="declaration_194c", targetTab="billing", targetSubTab="194c"',
        '- "ক্রেডিট নোট" -> targetTab="billing", targetSubTab="invoice", targetDocKind="Credit Note"',
        '- "ডেবিট নোট" -> targetTab="billing", targetSubTab="invoice", targetDocKind="Debit Note"',
        '- "কোটেশন" / "quotation" -> targetTab="billing", targetSubTab="quotation"',
        '- "ব্যাকআপ নাও" / "take backup" -> actionType="backup_now", targetTab="backup"',
        '- "এরর ক্লিন করো" / "run cleaner" / "clean errors" -> actionType="run_cleaner"',
        '- "প্রজেক্ট রিপোর্ট" / "project report" -> actionType="project_report"',
        '- "অটো ভাউচার" / "auto voucher" / "bank statement" -> actionType="auto_voucher", targetTab="bankImport"',
        '- "বিল রিসিভড" / "bill received" -> actionType="bill_received", targetTab="billReceivedLedger"',
        '- "পিওডি স্ক্যানার" / "pod scanner" -> actionType="pod_scanner", targetTab="podScanner"',
        '- Return concise polite replies in both spokenReplyEn and spokenReplyBn.',
      ]
        .filter(Boolean)
        .join('\n'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          actionType: { type: Type.STRING },
          targetTab: { type: Type.STRING },
          targetSubTab: { type: Type.STRING },
          targetDocKind: { type: Type.STRING },
          targetBusinessMode: { type: Type.STRING },
          partyName: { type: Type.STRING },
          docNo: { type: Type.STRING },
          printImmediately: { type: Type.BOOLEAN },
          fromCity: { type: Type.STRING },
          toCity: { type: Type.STRING },
          truckNo: { type: Type.STRING },
          driverName: { type: Type.STRING },
          freight: { type: Type.STRING },
          weight: { type: Type.STRING },
          packages: { type: Type.STRING },
          goodsDesc: { type: Type.STRING },
          ewayBillNo: { type: Type.STRING },
          spokenReplyEn: { type: Type.STRING },
          spokenReplyBn: { type: Type.STRING },
        },
        required: ['actionType', 'spokenReplyEn', 'spokenReplyBn'],
      },
    });

    if (aiRes.offlineFallback) {
      res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: aiRes.warnings });
      return;
    }

    const parsed = JSON.parse(aiRes.text || '{}');
    res.json({ ok: true, data: parsed, provider: aiRes.provider, model: aiRes.model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Voice AI routing unavailable';
    res.json({ ok: false, offlineFallback: true, provider: 'manual', warnings: [message] });
  }
});

async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });

    // Prevent @vite/client from opening a failing HMR WebSocket when HMR is disabled
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) {
  return url;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest' ||
            base === 'version.json' ||
            base === 'index.html'
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dolphin Road Carriers ERP server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
