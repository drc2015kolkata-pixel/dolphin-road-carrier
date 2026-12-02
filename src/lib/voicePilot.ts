import { verifyAdminPin } from './selfHealing';
import { BusinessMode, SheetTabId } from '../types/erp';

export type VoicePilotLang = 'bn' | 'en' | 'off';
export type VoiceLanguageChoice = 'en' | 'bn';

const VOICE_LANG_STORAGE_KEY = 'drc_voice_pilot_lang_v1';
const VOICE_ENABLED_STORAGE_KEY = 'drc_dolphin_voice_enabled_v1';
const VOICE_UNLOCK_SESSION_KEY = 'drc_voice_pilot_pin_unlocked_v1';

let ttsSpeakingNow = false;
let lastActionSpokenAt = 0;
let lastActionSpokenType = '';

export interface VoiceDraftFields {
  partyName?: string;
  consignorName?: string;
  consigneeName?: string;
  fromCity?: string;
  toCity?: string;
  deliverAt?: string;
  destination?: string;
  truckNo?: string;
  driverName?: string;
  goodsDesc?: string;
  freight?: string;
  weight?: string;
  packages?: string;
  ewayBillNo?: string;
}

export interface VoiceCommandIntent {
  transcript: string;
  blockedAction?: 'save' | 'print';
  explicitPrintCopies?: 1 | 2;
  targetTab?: SheetTabId;
  targetBusinessMode?: BusinessMode;
  targetSubTab?: string;
  targetDocKind?: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
  openVouchersSection?: boolean;
  ledgerLookupQuery?: string;
  draftFields: VoiceDraftFields;
  spokenReplyBn: string;
  spokenReplyEn: string;
}

export function getStoredVoiceEnabled(): boolean {
  try {
    const raw = localStorage.getItem(VOICE_ENABLED_STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // Ignore storage restriction
  }
  return true; // Auto-ON by default
}

export function setStoredVoiceEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(VOICE_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage restriction
  }
  if (!enabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      ttsSpeakingNow = false;
    } catch {
      // Ignore
    }
  }
}

export function getStoredVoicePilotLang(): VoicePilotLang {
  try {
    const raw = localStorage.getItem(VOICE_LANG_STORAGE_KEY);
    if (raw === 'bn' || raw === 'en') return raw;
  } catch {
    // Ignore storage restriction
  }
  return 'en';
}

export function getStoredVoiceLanguageChoice(): VoiceLanguageChoice {
  return getStoredVoicePilotLang() === 'bn' ? 'bn' : 'en';
}

export function setStoredVoicePilotLang(lang: VoicePilotLang): void {
  try {
    if (lang === 'off') {
      setStoredVoiceEnabled(false);
    } else {
      localStorage.setItem(VOICE_LANG_STORAGE_KEY, lang);
    }
  } catch {
    // Ignore storage restriction
  }
}

export function isVoicePilotUnlocked(): boolean {
  try {
    return sessionStorage.getItem(VOICE_UNLOCK_SESSION_KEY) === 'true';
  } catch {
    return false;
  }
}

export function unlockVoicePilotWithPin(pinInput: string): boolean {
  if (!verifyAdminPin(pinInput)) return false;
  try {
    sessionStorage.setItem(VOICE_UNLOCK_SESSION_KEY, 'true');
  } catch {
    // Ignore storage error
  }
  return true;
}

export function lockVoicePilot(): void {
  try {
    sessionStorage.removeItem(VOICE_UNLOCK_SESSION_KEY);
  } catch {
    // Ignore
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      ttsSpeakingNow = false;
    } catch {
      // Ignore
    }
  }
}

export function isVoiceTtsSpeaking(): boolean {
  return ttsSpeakingNow;
}

export function speakCalmVoice(
  text: string,
  lang: VoicePilotLang,
  enabledOverride?: boolean
): void {
  const active = enabledOverride !== undefined ? enabledOverride : getStoredVoiceEnabled();
  if (!active || lang === 'off') return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const clean = String(text || '').trim();
  if (!clean) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = 0.96;
    utterance.pitch = 1.0;
    utterance.volume = 0.95;
    utterance.lang = lang === 'bn' ? 'bn-IN' : 'en-IN';
    const voices = window.speechSynthesis.getVoices() || [];
    const matched = voices.find((v) =>
      lang === 'bn'
        ? v.lang.toLowerCase().startsWith('bn')
        : v.lang.toLowerCase().startsWith('en-in') || v.lang.toLowerCase().startsWith('en')
    );
    if (matched) utterance.voice = matched;
    ttsSpeakingNow = true;
    utterance.onend = () => {
      ttsSpeakingNow = false;
    };
    utterance.onerror = () => {
      ttsSpeakingNow = false;
    };
    // Safety release if browser doesn't fire onend
    window.setTimeout(() => {
      ttsSpeakingNow = false;
    }, 8000);
    window.speechSynthesis.speak(utterance);
  } catch {
    ttsSpeakingNow = false;
  }
}

/**
 * Spoken confirmation on button clicks whenever Voice AI is ON:
 * - Save: "Saved successfully." (English) / "সেভ হয়ে গেছে।" (Bengali)
 * - Yes: "Yes" (English) / "হ্যাঁ" (Bengali)
 * - No: "No" (English) / "না" (Bengali)
 */
export function speakVoiceAction(
  action: 'save' | 'yes' | 'no',
  overrideLang?: VoiceLanguageChoice,
  overrideEnabled?: boolean
): void {
  const enabled = overrideEnabled !== undefined ? overrideEnabled : getStoredVoiceEnabled();
  if (!enabled) return;

  const now = Date.now();
  if (action === lastActionSpokenType && now - lastActionSpokenAt < 500) {
    return;
  }
  lastActionSpokenAt = now;
  lastActionSpokenType = action;

  const lang: VoiceLanguageChoice = overrideLang || getStoredVoiceLanguageChoice();
  const phrase =
    action === 'save'
      ? lang === 'bn'
        ? 'সেভ হয়ে গেছে।'
        : 'Saved successfully.'
      : action === 'yes'
      ? lang === 'bn'
        ? 'হ্যাঁ'
        : 'Yes'
      : lang === 'bn'
      ? 'না'
      : 'No';

  speakCalmVoice(phrase, lang, true);
}

export function getStaffReadOnlyVoiceHint(
  lang: VoicePilotLang,
  activeTab: string,
  businessMode: BusinessMode
): string {
  if (lang === 'bn') {
    return `ডলফিন ভয়েস AI সক্রিয়: আপনি ${businessMode} বিভাগে (${activeTab}) আছেন। স্ক্রিন খুলতে বা পার্টি লেজার ও আউটস্ট্যান্ডিং দেখতে সরাসরি বলুন।`;
  }
  return `Dolphin Voice AI active in ${businessMode} (${activeTab}). Say "Open Bilty", "Open Invoice", or "Show [Party] ledger and outstanding".`;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function startVoiceListening(opts: {
  lang: VoicePilotLang;
  onResult: (transcript: string) => void;
  onError: (msg: string) => void;
  onEnd: () => void;
}): (() => void) | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    opts.onError('Speech recognition is not supported on this browser.');
    return null;
  }
  try {
    const recognition = new Ctor();
    recognition.lang = opts.lang === 'bn' ? 'bn-IN' : 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;

    recognition.onresult = (event) => {
      if (ttsSpeakingNow) return;
      const text = String(event.results?.[0]?.[0]?.transcript || '').trim();
      if (text) opts.onResult(text);
    };
    recognition.onerror = (err) => {
      opts.onError(err?.error ? `Mic error: ${err.error}` : 'Microphone capture stopped.');
    };
    recognition.onend = () => {
      opts.onEnd();
    };
    recognition.start();
    return () => {
      try {
        recognition.stop();
      } catch {
        // Ignore stop error
      }
    };
  } catch {
    opts.onError('Unable to start microphone listener.');
    return null;
  }
}

/**
 * Starts continuous always-ready SpeechRecognition when Dolphin Voice AI is ON.
 * Auto-restarts gracefully on normal timeouts and pauses cleanly on explicit permission denial.
 */
export function startContinuousVoiceListening(opts: {
  lang: VoiceLanguageChoice;
  onResult: (transcript: string) => void;
  onListeningChange: (active: boolean) => void;
  onPermissionBlocked: (reason: string) => void;
}): () => void {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    opts.onListeningChange(false);
    return () => {};
  }

  let disposed = false;
  let recognition: SpeechRecognitionInstanceLike | null = null;
  let restartTimer: number | null = null;
  let permissionBlocked = false;

  const scheduleRestart = (delayMs = 500) => {
    if (disposed || permissionBlocked) return;
    if (restartTimer) window.clearTimeout(restartTimer);
    restartTimer = window.setTimeout(() => {
      if (!disposed && !permissionBlocked) {
        launch();
      }
    }, delayMs);
  };

  const launch = () => {
    if (disposed || permissionBlocked) return;
    try {
      const rec = new Ctor();
      recognition = rec;
      rec.lang = opts.lang === 'bn' ? 'bn-IN' : 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.continuous = true;

      rec.onresult = (event) => {
        if (disposed || ttsSpeakingNow) return;
        const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : event.results.length - 1;
        for (let i = Math.max(0, startIdx); i < event.results.length; i++) {
          const res = event.results[i];
          if (res?.isFinal === false) continue;
          const text = String(res?.[0]?.transcript || '').trim();
          if (text) opts.onResult(text);
        }
      };

      rec.onerror = (err) => {
        const code = String(err?.error || '').toLowerCase();
        if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
          permissionBlocked = true;
          opts.onListeningChange(false);
          opts.onPermissionBlocked(
            code === 'not-allowed'
              ? 'Microphone permission needed — tap anywhere or click Voice: ON to allow mic.'
              : `Microphone unavailable (${code}).`
          );
          return;
        }
        // Recover quietly from no-speech / network / aborted
        opts.onListeningChange(false);
      };

      rec.onend = () => {
        opts.onListeningChange(false);
        if (!disposed && !permissionBlocked) {
          scheduleRestart(600);
        }
      };

      rec.start();
      opts.onListeningChange(true);
    } catch {
      opts.onListeningChange(false);
      // Likely waiting for first user gesture in strict browser policy
      permissionBlocked = true;
      opts.onPermissionBlocked('Waiting for first click/tap to start microphone.');
    }
  };

  launch();

  return () => {
    disposed = true;
    if (restartTimer) window.clearTimeout(restartTimer);
    try {
      recognition?.stop();
    } catch {
      // Ignore stop error
    }
    opts.onListeningChange(false);
  };
}

function cleanPartyQueryText(raw: string): string {
  return String(raw || '')
    .replace(/\b(show|open|view|check|find|get|display|me|the|party|account|ledger|and|with|outstanding|pending|balance|due|dues|hisab|of|for|please)\b/gi, ' ')
    .replace(/(এর|য়ের|-এর|র|লেজার|ও|এবং|আউটস্ট্যান্ডিং|বাকি|হিসাব|দেখাও|খোলো|দাও|করো)/g, ' ')
    .replace(/['’]s\b/gi, ' ')
    .replace(/[?,!.।\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchPartyNameForVoice(query: string, knownParties: string[]): string {
  const qClean = cleanPartyQueryText(query).toLowerCase();
  if (!qClean) return '';

  const uniqueParties = Array.from(new Set(knownParties.map((p) => p.trim()).filter(Boolean)));
  // 1) Exact substring match
  const exact = uniqueParties.find((p) => p.toLowerCase() === qClean);
  if (exact) return exact;

  const qNorm = qClean.replace(/\b(pvt|private|ltd|limited|co|company|m\/s|ms)\b/g, '').replace(/\s+/g, ' ').trim();
  const containsHit = uniqueParties.find((p) => {
    const pl = p.toLowerCase();
    return pl.includes(qNorm) || (qNorm.length >= 4 && qNorm.includes(pl.replace(/\b(pvt|ltd|limited)\b/g, '').trim()));
  });
  if (containsHit) return containsHit;

  // 2) Token overlap scoring
  const qTokens = qNorm.split(' ').filter((w) => w.length >= 2);
  let best = '';
  let bestScore = 0;
  for (const p of uniqueParties) {
    const pLower = p.toLowerCase();
    const hits = qTokens.filter((t) => pLower.includes(t)).length;
    if (hits > 0) {
      const score = hits / Math.max(1, qTokens.length);
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }
  return best || cleanPartyQueryText(query);
}

export function parseVoiceCommandIntent(
  rawTranscript: string,
  knownParties: string[] = []
): VoiceCommandIntent {
  const transcript = String(rawTranscript || '').trim();
  const lower = transcript.toLowerCase();

  // Explicit Voice Print 1 sheet / 2 copies (never auto-save; ambiguous print stays blocked)
  if (/(print|প্রিন্ট|ছাপাও)/i.test(lower)) {
    const isTwo =
      /\b(2|two|double|duplicate)\b/i.test(lower) || /(২|দুই|ডাবল|দুটি|দুটো)/.test(lower);
    const isOne =
      /\b(1|one|single)\b/i.test(lower) || /(১|এক|একটি|একটা|সিঙ্গেল)/.test(lower);
    if (isTwo || isOne) {
      const copies: 1 | 2 = isTwo ? 2 : 1;
      return {
        transcript,
        explicitPrintCopies: copies,
        draftFields: {},
        spokenReplyBn: `আপনার নির্দেশ অনুযায়ী ${copies === 2 ? '২ কপি' : '১ কপি'} ম্যানুয়াল প্রিন্ট ডায়ালগ খোলা হচ্ছে।`,
        spokenReplyEn: `Opening manual print dialog for ${copies} ${copies === 2 ? 'copies' : 'sheet'}.`,
      };
    }
    return {
      transcript,
      blockedAction: 'print',
      draftFields: {},
      spokenReplyBn:
        'ভয়েস দিয়ে প্রিন্ট করতে স্পষ্টভাবে "প্রিন্ট ১ কপি" বা "প্রিন্ট ২ কপি" বলুন, অথবা স্ক্রিনের Print বাটনে ক্লিক করুন।',
      spokenReplyEn:
        'To print by voice, say clearly "Print 1 sheet" or "Print 2 copies", or click Print manually on screen.',
    };
  }
  if (/\b(save|submit|সেভ|সংরক্ষণ)\b/i.test(lower)) {
    return {
      transcript,
      blockedAction: 'save',
      draftFields: {},
      spokenReplyBn:
        'নিরাপত্তা নীতি অনুযায়ী ভয়েস দিয়ে অটো-সেভ করা হয় না। ড্রাফট যাচাই করে নিজে সেভ বাটনে ক্লিক করুন।',
      spokenReplyEn:
        'For safety, auto-saving by voice is blocked. Review the draft fields and click Save manually.',
    };
  }

  // PRIORITY 1: Party Ledger & Outstanding Lookup
  const hasLedgerOrOutstandingWord =
    /\b(ledger|outstanding|balance|hisab|dues?)\b|লেজার|আউটস্ট্যান্ডিং|বাকি|হিসাব/i.test(lower);
  if (hasLedgerOrOutstandingWord) {
    const extracted = matchPartyNameForVoice(transcript, knownParties);
    if (extracted && extracted.length >= 2) {
      return {
        transcript,
        targetTab: 'roleLedgers',
        targetSubTab: 'party',
        ledgerLookupQuery: extracted,
        draftFields: { partyName: extracted },
        spokenReplyBn: `আপনার উইন্ডোতে দেখানো হয়েছে, দেখে নিন। ${extracted}-এর লেজার লোড করা হয়েছে।`,
        spokenReplyEn: `Shown on your window. Loading ledger and outstanding for ${extracted}.`,
      };
    }
  }

  let targetBusinessMode: BusinessMode | undefined;
  let targetTab: SheetTabId | undefined;
  let targetSubTab: string | undefined;
  let targetDocKind: VoiceCommandIntent['targetDocKind'];
  let openVouchersSection = false;
  let moduleLabelEn = 'Screen';
  let moduleLabelBn = 'স্ক্রিন';

  // Business mode switching
  if (/\b(ptl|পার্সেল)\b/i.test(lower)) targetBusinessMode = 'PTL';
  else if (/\b(courier|কুরিয়ার)\b/i.test(lower)) targetBusinessMode = 'COURIER';
  else if (/\b(logistics|লজিস্টিক্স)\b/i.test(lower)) targetBusinessMode = 'LOGISTICS';
  else if (/\b(ftl|ট্রাক|ফুল লোড)\b/i.test(lower)) targetBusinessMode = 'FTL';

  // PRIORITY 2: Specific Screen Navigation (with exact requested English & Bengali templates)
  if (/\b(all in one|master sheet|bilty|এন্ট্রি শিট|মাস্টার শিট)\b|বিলটি|বিল্টি/i.test(lower)) {
    targetTab = 'allInOne';
    moduleLabelEn = 'Bilty';
    moduleLabelBn = 'বিলটি';
  } else if (/\b(credit note)\b|ক্রেডিট নোট/i.test(lower)) {
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Credit Note';
    moduleLabelEn = 'Credit Note';
    moduleLabelBn = 'ক্রেডিট নোট';
  } else if (/\b(debit note)\b|ডেবিট নোট/i.test(lower)) {
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Debit Note';
    moduleLabelEn = 'Debit Note';
    moduleLabelBn = 'ডেবিট নোট';
  } else if (/\b(quotation|quote)\b|কোটেশন|দরপত্র/i.test(lower)) {
    targetTab = 'billing';
    targetSubTab = 'quotation';
    moduleLabelEn = 'Quotation';
    moduleLabelBn = 'কোটেশন';
  } else if (/\b(194c|declaration)\b|ডিক্লারেশন|১৯৪সি/i.test(lower)) {
    targetTab = 'billing';
    targetSubTab = '194c';
    moduleLabelEn = '194C Declaration';
    moduleLabelBn = '১৯৪সি ডিক্লারেশন';
  } else if (/\b(bill|billing|invoice|tax invoice)\b|ইনভয়েস|বিল(?!টি|্টি)/i.test(lower)) {
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Tax Invoice';
    moduleLabelEn = 'Invoice';
    moduleLabelBn = 'ইনভয়েস';
  } else if (/\b(auto\s*voucher|bank\s*statement|reconciler)\b|অটো ভাউচার|ব্যাংক স্টেটমেন্ট/i.test(lower)) {
    targetTab = 'bankImport';
    moduleLabelEn = 'Auto Voucher';
    moduleLabelBn = 'অটো ভাউচার';
  } else if (/\b(vouchers?)\b|ভাউচার/i.test(lower)) {
    targetTab = 'dashboard';
    openVouchersSection = true;
    moduleLabelEn = 'Vouchers';
    moduleLabelBn = 'ভাউচার';
  } else if (/\b(challan|lorry hire|lorry)\b|চালান|লরি ভাড়া/i.test(lower)) {
    targetTab = 'lorryHire';
    moduleLabelEn = 'Challan';
    moduleLabelBn = 'চালান';
  } else if (/\b(lr|cn|consignment)\b|এলআর|কনসাইনমেন্ট/i.test(lower)) {
    targetTab = 'lr';
    moduleLabelEn = 'LR Consignment';
    moduleLabelBn = 'এলআর কনসাইনমেন্ট';
  } else if (/\b(pod scanner|scanner|scan pod|pod)\b|পিওডি|স্ক্যানার/i.test(lower)) {
    targetTab = 'podScanner';
    moduleLabelEn = 'POD Scanner';
    moduleLabelBn = 'পিওডি স্ক্যানার';
  } else if (/\b(party directory|1000|directory)\b|পার্টি ডিরেক্টরি|সব পার্টি/i.test(lower)) {
    targetTab = 'partyDirectory';
    moduleLabelEn = 'Party Directory';
    moduleLabelBn = 'পার্টি ডিরেক্টরি';
  } else if (/\b(tally ledger|role ledger|all ledger|ledger|outstanding)\b|ট্যালি লেজার|লেজার|হিসাব খাতা|স্টাফ লেজার/i.test(lower)) {
    targetTab = 'roleLedgers';
    moduleLabelEn = 'Role Ledger';
    moduleLabelBn = 'লেজার';
  } else if (/\b(broker)\b|ব্রোকার|দালাল/i.test(lower)) {
    targetTab = 'master';
    targetSubTab = 'brokers';
    moduleLabelEn = 'Broker Master';
    moduleLabelBn = 'ব্রোকার মাস্টার';
  } else if (/\b(driver)\b|ড্রাইভার|চালক/i.test(lower)) {
    targetTab = 'master';
    targetSubTab = 'drivers';
    moduleLabelEn = 'Driver Master';
    moduleLabelBn = 'ড্রাইভার মাস্টার';
  } else if (/\b(owner)\b|লরি মালিক|মালিক/i.test(lower)) {
    targetTab = 'master';
    targetSubTab = 'owners';
    moduleLabelEn = 'Owner Master';
    moduleLabelBn = 'ওনার মাস্টার';
  } else if (/\b(vehicle|truck)\b|গাড়ি/i.test(lower)) {
    targetTab = 'master';
    targetSubTab = 'vehicles';
    moduleLabelEn = 'Vehicle Master';
    moduleLabelBn = 'গাড়ি মাস্টার';
  } else if (/\b(party|parties|master|customer)\b|পার্টি|মাস্টার|গ্রাহক/i.test(lower)) {
    targetTab = 'master';
    targetSubTab = 'parties';
    moduleLabelEn = 'Party Master';
    moduleLabelBn = 'পার্টি মাস্টার';
  } else if (/\b(settings|parameter|branding|stamp)\b|সেটিংস|লোগো|স্ট্যাম্প/i.test(lower)) {
    targetTab = 'settings';
    moduleLabelEn = 'Settings';
    moduleLabelBn = 'সেটিংস';
  } else if (/\b(backup|restore|housekeeping|dbf)\b|ব্যাকআপ/i.test(lower)) {
    targetTab = 'backup';
    moduleLabelEn = 'Backup & Housekeeping';
    moduleLabelBn = 'ব্যাকআপ';
  } else if (/\b(gst|report|reports|gstr)\b|রিপোর্ট|জিএসটি/i.test(lower)) {
    targetTab = 'reports';
    moduleLabelEn = 'Reports';
    moduleLabelBn = 'রিপোর্টস';
  } else if (/\b(guide|book|help)\b|গাইড|নিয়ম/i.test(lower)) {
    targetTab = 'guide';
    moduleLabelEn = 'Operating Book';
    moduleLabelBn = 'অপারেটিং বুক';
  } else if (/\b(dashboard|home)\b|ড্যাশবোর্ড|হোম/i.test(lower)) {
    targetTab = 'dashboard';
    moduleLabelEn = 'Dashboard';
    moduleLabelBn = 'ড্যাশবোর্ড';
  }

  // Parse structured draft fields from voice phrase (English & Bengali)
  const draftFields: VoiceDraftFields = {};

  const truckMatch = transcript.match(/\b([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4})\b/i);
  if (truckMatch) {
    draftFields.truckNo = truckMatch[1].replace(/\s+/g, '').toUpperCase();
  }

  const enRoute = transcript.match(
    /(?:from\s+)?([A-Za-z][A-Za-z\s]{2,22}?)\s+(?:to|থেকে)\s+([A-Za-z][A-Za-z\s]{2,22}?)(?:\s+(?:freight|amount|truck|party|weight|rs|rupees|টাকা|ভাড়া)|$)/i
  );
  const bnRoute = transcript.match(
    /([^\s,]+(?:\s+[^\s,]+)?)\s+থেকে\s+([^\s,]+(?:\s+[^\s,]+)?)/
  );
  if (enRoute) {
    draftFields.fromCity = enRoute[1].trim();
    draftFields.toCity = enRoute[2].trim();
    draftFields.destination = `${draftFields.fromCity} to ${draftFields.toCity}`;
  } else if (bnRoute) {
    draftFields.fromCity = bnRoute[1].trim();
    draftFields.toCity = bnRoute[2].trim();
    draftFields.destination = `${draftFields.fromCity} to ${draftFields.toCity}`;
  }

  const amtMatch = transcript.match(
    /(?:freight|amount|rate|rs|rupees|ভাড়া|টাকা)\s*[:\-]?\s*(\d{3,7})/i
  );
  if (amtMatch) {
    draftFields.freight = amtMatch[1];
  }

  const partyMatch = transcript.match(
    /(?:party|customer|পার্টি)\s+([A-Za-z0-9\s.&'-]{2,40}?)(?:\s+(?:from|to|truck|freight|weight|driver)|$)/i
  );
  if (partyMatch) {
    draftFields.partyName = partyMatch[1].trim();
  }
  const consignorMatch = transcript.match(
    /(?:consignor|কনসাইনর)\s+([A-Za-z0-9\s.&'-]{2,40}?)(?:\s+(?:consignee|from|to|truck)|$)/i
  );
  if (consignorMatch) {
    draftFields.consignorName = consignorMatch[1].trim();
  }
  const consigneeMatch = transcript.match(
    /(?:consignee|কনসাইনি)\s+([A-Za-z0-9\s.&'-]{2,40}?)(?:\s+(?:from|to|truck|freight)|$)/i
  );
  if (consigneeMatch) {
    draftFields.consigneeName = consigneeMatch[1].trim();
  }

  const ewbMatch = transcript.match(/\b(\d{12})\b/);
  if (ewbMatch) {
    draftFields.ewayBillNo = ewbMatch[1];
  }

  const filledCount = Object.keys(draftFields).length;

  const spokenReplyEn = targetTab
    ? `This ${moduleLabelEn} is open on your window.${
        filledCount > 0 ? ` Populated ${filledCount} field(s).` : ''
      }`
    : targetBusinessMode
    ? `Switched to ${targetBusinessMode} division on your window.`
    : filledCount > 0
    ? `Populated ${filledCount} draft field(s). Please verify before manual Save.`
    : `Heard: "${transcript}".`;

  const spokenReplyBn = targetTab
    ? `আপনার উইন্ডোতে ${moduleLabelBn} খোলা হয়েছে।${
        filledCount > 0 ? ` ${filledCount}টি ঘর পূরণ করা হয়েছে।` : ''
      }`
    : targetBusinessMode
    ? `আপনার উইন্ডোতে ${targetBusinessMode} বিভাগ খোলা হয়েছে।`
    : filledCount > 0
    ? `${filledCount}টি ড্রাফট ঘর পূরণ করা হয়েছে।`
    : `শোনা হয়েছে: "${transcript}"।`;

  return {
    transcript,
    targetBusinessMode,
    targetTab,
    targetSubTab,
    targetDocKind,
    openVouchersSection,
    draftFields,
    spokenReplyBn,
    spokenReplyEn,
  };
}
