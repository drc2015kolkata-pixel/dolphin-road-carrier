import { verifyAdminPin } from './selfHealing';
import { getErpAuthHeaders } from './firestoreStore';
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
  actionType?: string;
  blockedAction?: 'save' | 'print';
  explicitPrintCopies?: 1 | 2;
  targetTab?: SheetTabId;
  targetBusinessMode?: BusinessMode;
  targetSubTab?: string;
  targetDocKind?: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
  reportSubTab?: string;
  finalResultsView?: 'trialBalance' | 'incomeExp' | 'balanceSheet';
  openVouchersSection?: boolean;
  ledgerLookupQuery?: string;
  docNoQuery?: string;
  printDocRequested?: boolean;
  triggerSystemAction?: 'backup_now' | 'run_cleaner' | 'project_report';
  usedGemini?: boolean;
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

function extractDocNumberForVoice(raw: string): string {
  const fullSlash = raw.match(/\b([A-Za-z]{2,6}\s*[\/\-]\s*\d{1,5}(?:\s*[\/\-]\s*\d{2,4})?)\b/);
  if (fullSlash) return fullSlash[1].replace(/\s+/g, '').toUpperCase();
  const tagged = raw.match(/(?:bill|invoice|inv|cn|lr|challan|বিল|ইনভয়েস|সিএন|চালান)\s*(?:no|number|নং|#)?\s*[:\-]?\s*([A-Za-z0-9\/\-]{1,20})/i);
  if (tagged && !/^(show|open|print|make|create|দেখাও|খোলো|প্রিন্ট|বানাও)$/i.test(tagged[1])) {
    return tagged[1].trim().toUpperCase();
  }
  const isolatedDigits = raw.match(/\b(\d{1,5})\b/);
  if (isolatedDigits) return isolatedDigits[1];
  return '';
}

function cleanActionPartyText(raw: string): string {
  return String(raw || '')
    .replace(/\b(create|make|new|open|generate|prepare|for|to|of|bill|invoice|tax|credit|debit|note|quotation|declaration|194c|cn|lr|bilty|lorry|hire|challan|party|customer|from|truck|freight|weight|rs|rupees)\b/gi, ' ')
    .replace(/(বিল|ইনভয়েস|সিএন|বিলটি|বিল্টি|লরি|হায়ার|চালান|ডিক্লারেশন|বানাও|করো|খোলো|দাও|নতুন|পার্টি|এর|য়ের|-র|-এর|র|জন্য)/g, ' ')
    .replace(/[?,!.।\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVoiceCommandIntent(
  rawTranscript: string,
  knownParties: string[] = []
): VoiceCommandIntent {
  const transcript = String(rawTranscript || '').trim();
  const lower = transcript.toLowerCase();

  // Safety guard: explicit Save via voice stays blocked for safety
  if (/\b(save|submit)\b|সেভ|সংরক্ষণ/i.test(lower)) {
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

  // Extract draft fields early so CN/Bill/Lorry Hire commands can all auto-fill smoothly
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

  const wtMatch = transcript.match(/(?:weight|wt|ton|mt|ওজন|টন)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i);
  if (wtMatch) {
    draftFields.weight = wtMatch[1];
  }

  const pkgMatch = transcript.match(/(?:pkg|packages?|bags?|boxes?|প্যাকেজ|বস্তা|বক্স)\s*[:\-]?\s*(\d{1,5})/i);
  if (pkgMatch) {
    draftFields.packages = pkgMatch[1];
  }

  const partyMatch = transcript.match(
    /(?:party|customer|পার্টি)\s+([A-Za-z0-9\s.&'-]{2,40}?)(?:\s+(?:from|to|truck|freight|weight|driver)|$)/i
  );
  if (partyMatch) {
    draftFields.partyName = matchPartyNameForVoice(partyMatch[1].trim(), knownParties);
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

  // PRIORITY 0A: Specific Document Lookup / View / Print ("[Bill/CN No] দেখাও বা প্রিন্ট করো", "Print Bill 104", "Show CN KOL-146")
  const mentionsDocType = /\b(bill|invoice|inv|cn|lr|bilty|challan)\b|বিল(?!টি|্টি)|ইনভয়েস|সিএন|এলআর|চালান/i.test(lower);
  const mentionsShowOrPrint = /\b(show|open|view|preview|print|download)\b|দেখাও|খোলো|প্রিন্ট|ছাপাও/i.test(lower);
  const extractedDocNo = extractDocNumberForVoice(transcript);
  const wantsPrintDoc = /(print|প্রিন্ট|ছাপাও)/i.test(lower);

  if (mentionsDocType && mentionsShowOrPrint && extractedDocNo && !/(create|make|new|বানাও|নতুন)/i.test(lower)) {
    return {
      transcript,
      actionType: 'view_or_print_doc',
      docNoQuery: extractedDocNo,
      printDocRequested: wantsPrintDoc,
      draftFields,
      spokenReplyBn: wantsPrintDoc
        ? `${extractedDocNo} খুঁজে প্রিন্ট ও প্রিভিউ খোলা হচ্ছে।`
        : `${extractedDocNo} খুঁজে আপনার উইন্ডোতে দেখানো হচ্ছে।`,
      spokenReplyEn: wantsPrintDoc
        ? `Locating ${extractedDocNo} and opening print dialog.`
        : `Locating ${extractedDocNo} and opening document preview.`,
    };
  }

  // Generic Voice Print 1 sheet / 2 copies (when not targeting a specific Bill/CN No)
  if (wantsPrintDoc) {
    const isTwo =
      /\b(2|two|double|duplicate)\b/i.test(lower) || /(২|দুই|ডাবল|দুটি|দুটো)/.test(lower);
    const isOne =
      /\b(1|one|single)\b/i.test(lower) || /(১|এক|একটি|একটা|সিঙ্গেল)/.test(lower);
    if (isTwo || isOne) {
      const copies: 1 | 2 = isTwo ? 2 : 1;
      return {
        transcript,
        actionType: 'print',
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
        'ভয়েস দিয়ে প্রিন্ট করতে ডকুমেন্ট নম্বর (যেমন "বিল ১০৪ প্রিন্ট করো") অথবা "প্রিন্ট ১ কপি / ২ কপি" বলুন।',
      spokenReplyEn:
        'Say a document number (e.g. "Print Bill 104") or "Print 1 sheet" / "Print 2 copies".',
    };
  }

  // PRIORITY 0B: System Actions (Backup Now, Daily Error Cleaner, Project Report)
  if (/(backup|sync\s*drive|google\s*drive\s*backup)|ব্যাকআপ|ড্রাইভ ব্যাকআপ/i.test(lower)) {
    return {
      transcript,
      actionType: 'backup_now',
      targetTab: 'backup',
      triggerSystemAction: 'backup_now',
      draftFields,
      spokenReplyBn: 'ব্যাকআপ বিভাগ খোলা হয়েছে এবং গুগল ড্রাইভ সিঙ্ক শুরু করা হচ্ছে।',
      spokenReplyEn: 'Opening Backup & Cloud Sync and starting Google Drive vault backup.',
    };
  }
  if (/(clean\s*errors?|run\s*cleaner|error\s*clean|system\s*doctor|ai\s*doctor|repair\s*errors?)|এরর\s*ক্লিন|ত্রুটি\s*মেরামত|ডাক্তার/i.test(lower)) {
    return {
      transcript,
      actionType: 'run_cleaner',
      triggerSystemAction: 'run_cleaner',
      draftFields,
      spokenReplyBn: 'দৈনিক AI এরর ক্লিনার ও স্বয়ংক্রিয় মেরামত চালানো হচ্ছে।',
      spokenReplyEn: 'Running Daily AI Error Cleaner and silent ledger repair now.',
    };
  }
  if (/(project\s*report|master\s*blueprint|report\s*book)|প্রজেক্ট\s*রিপোর্ট|রিপোর্ট\s*বই/i.test(lower)) {
    return {
      transcript,
      actionType: 'project_report',
      targetTab: 'settings',
      triggerSystemAction: 'project_report',
      draftFields,
      spokenReplyBn: 'বাইলিঙ্গুয়াল প্রজেক্ট রিপোর্ট বই তৈরি ও প্রিভিউ করা হচ্ছে।',
      spokenReplyEn: 'Generating live Bilingual Project Report Book and AI Blueprint.',
    };
  }

  // PRIORITY 1: Balance Sheet / P&L / Trial Balance
  if (/(balance\s*sheet|final\s*results?)|ব্যালেন্স\s*শিট|স্থিতিপত্র/i.test(lower)) {
    return {
      transcript,
      actionType: 'balance_sheet',
      targetTab: 'mis',
      reportSubTab: 'finalResults',
      finalResultsView: 'balanceSheet',
      draftFields,
      spokenReplyBn: 'আপনার উইন্ডোতে ব্যালেন্স শিট খোলা হয়েছে।',
      spokenReplyEn: 'Balance Sheet is open on your window.',
    };
  }
  if (/(profit\s*(?:&|and)?\s*loss|p\s*&\s*l|income\s*(?:&|and)?\s*exp)|লাভ\s*ক্ষতি|আয়\s*ব্যয়/i.test(lower)) {
    return {
      transcript,
      actionType: 'balance_sheet',
      targetTab: 'mis',
      reportSubTab: 'finalResults',
      finalResultsView: 'incomeExp',
      draftFields,
      spokenReplyBn: 'আয়-ব্যয় ও লাভ-ক্ষতি (P&L) হিসাব খোলা হয়েছে।',
      spokenReplyEn: 'Income & Expenditure (Profit & Loss) is open on your window.',
    };
  }
  if (/(trial\s*balance)|ট্রায়াল\s*ব্যালেন্স/i.test(lower)) {
    return {
      transcript,
      actionType: 'balance_sheet',
      targetTab: 'mis',
      reportSubTab: 'finalResults',
      finalResultsView: 'trialBalance',
      draftFields,
      spokenReplyBn: 'ট্রায়াল ব্যালেন্স আপনার উইন্ডোতে খোলা হয়েছে।',
      spokenReplyEn: 'Trial Balance is open on your window.',
    };
  }

  // PRIORITY 2: Party Ledger & Outstanding Lookup
  const hasLedgerWord = /\b(ledger|hisab|khata|statement)\b|লেজার|হিসাব|খাতা/i.test(lower);
  const hasOutstandingWord = /\b(outstanding|dues?|pending)\b|আউটস্ট্যান্ডিং|বাকি|বকেয়া/i.test(lower);
  if (hasLedgerWord || hasOutstandingWord) {
    const extracted = matchPartyNameForVoice(transcript, knownParties);
    if (extracted && extracted.length >= 2 && !/^(all|party|outstanding|pending|report|সব|পার্টি)$/i.test(extracted)) {
      return {
        transcript,
        actionType: 'open_ledger',
        targetTab: 'roleLedgers',
        targetSubTab: 'party',
        ledgerLookupQuery: extracted,
        draftFields: { ...draftFields, partyName: extracted },
        spokenReplyBn: `আপনার উইন্ডোতে দেখানো হয়েছে, দেখে নিন। ${extracted}-এর লেজার লোড করা হয়েছে।`,
        spokenReplyEn: `Shown on your window. Loading ledger and outstanding for ${extracted}.`,
      };
    }
    if (hasOutstandingWord) {
      return {
        transcript,
        actionType: 'outstanding_report',
        targetTab: 'reports',
        reportSubTab: 'partyOutstanding',
        draftFields,
        spokenReplyBn: 'পার্টি-ভিত্তিক বকেয়া (Outstanding) রিপোর্ট খোলা হয়েছে।',
        spokenReplyEn: 'Party-wise Outstanding Report is open on your window.',
      };
    }
  }

  let actionType = 'navigate';
  let targetBusinessMode: BusinessMode | undefined;
  let targetTab: SheetTabId | undefined;
  let targetSubTab: string | undefined;
  let targetDocKind: VoiceCommandIntent['targetDocKind'];
  let reportSubTab: string | undefined;
  let openVouchersSection = false;
  let moduleLabelEn = 'Screen';
  let moduleLabelBn = 'স্ক্রিন';

  // Business mode switching
  if (/\b(ptl|পার্সেল)\b|পিটিএল/i.test(lower)) targetBusinessMode = 'PTL';
  else if (/\b(courier)\b|কুরিয়ার/i.test(lower)) targetBusinessMode = 'COURIER';
  else if (/\b(logistics)\b|লজিস্টিক্স/i.test(lower)) targetBusinessMode = 'LOGISTICS';
  else if (/\b(ftl|full\s*load)\b|এফটিএল|ফুল\s*লোড/i.test(lower)) targetBusinessMode = 'FTL';

  // PRIORITY 3: Specific Create/Open Module Intents (with inline party auto-fill!)
  if (/\b(194c|declaration)\b|ডিক্লারেশন|১৯৪সি/i.test(lower)) {
    actionType = 'declaration_194c';
    targetTab = 'billing';
    targetSubTab = '194c';
    moduleLabelEn = '194C Declaration';
    moduleLabelBn = '১৯৪সি ডিক্লারেশন';
    if (!draftFields.partyName) {
      const candidate = cleanActionPartyText(transcript);
      if (candidate.length >= 2) {
        draftFields.partyName = matchPartyNameForVoice(candidate, knownParties);
      }
    }
  } else if (/\b(credit note)\b|ক্রেডিট নোট/i.test(lower)) {
    actionType = 'credit_note';
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Credit Note';
    moduleLabelEn = 'Credit Note';
    moduleLabelBn = 'ক্রেডিট নোট';
  } else if (/\b(debit note)\b|ডেবিট নোট/i.test(lower)) {
    actionType = 'debit_note';
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Debit Note';
    moduleLabelEn = 'Debit Note';
    moduleLabelBn = 'ডেবিট নোট';
  } else if (/\b(quotation|quote)\b|কোটেশন|দরপত্র/i.test(lower)) {
    actionType = 'quotation';
    targetTab = 'billing';
    targetSubTab = 'quotation';
    moduleLabelEn = 'Quotation';
    moduleLabelBn = 'কোটেশন';
  } else if (/\b(bill\s*received|acknowledgement|received\s*register)\b|বিল\s*রিসিভড|প্রাপ্তি\s*রেজিস্টার/i.test(lower)) {
    actionType = 'bill_received';
    targetTab = 'billReceivedLedger';
    moduleLabelEn = 'Bill Received Register';
    moduleLabelBn = 'বিল রিসিভড রেজিস্টার';
  } else if (/\b(bill|billing|invoice|tax invoice)\b|ইনভয়েস|বিল(?!টি|্টি)/i.test(lower)) {
    actionType = 'create_bill';
    targetTab = 'billing';
    targetSubTab = 'invoice';
    targetDocKind = 'Tax Invoice';
    moduleLabelEn = 'Tax Invoice';
    moduleLabelBn = 'বিল / ইনভয়েস';
    if (!draftFields.partyName) {
      const candidate = cleanActionPartyText(transcript);
      if (candidate.length >= 2) {
        draftFields.partyName = matchPartyNameForVoice(candidate, knownParties);
      }
    }
  } else if (/\b(lorry\s*hire|challan)\b|লরি\s*হায়ার|লরি\s*ভাড়া|চালান/i.test(lower)) {
    actionType = 'lorry_hire';
    targetTab = 'lorryHire';
    moduleLabelEn = 'Lorry Hire & Challan';
    moduleLabelBn = 'লরি হায়ার ও চালান';
  } else if (/\b(all in one|master sheet|bilty|lr|cn|consignment)\b|বিলটি|বিল্টি|সিএন|এলআর|কনসাইনমেন্ট/i.test(lower)) {
    actionType = 'create_cn';
    targetTab = 'allInOne';
    moduleLabelEn = 'Bilty / CN Entry';
    moduleLabelBn = 'বিলটি / সিএন শিট';
    if (!draftFields.partyName && !draftFields.consignorName) {
      const candidate = cleanActionPartyText(transcript);
      if (candidate.length >= 2 && candidate.length <= 45) {
        const matched = matchPartyNameForVoice(candidate, knownParties);
        if (matched && knownParties.some((p) => p.toLowerCase() === matched.toLowerCase())) {
          draftFields.partyName = matched;
          draftFields.consignorName = matched;
        }
      }
    }
  } else if (/\b(auto\s*voucher|bank\s*statement|reconciler)\b|অটো ভাউচার|ব্যাংক স্টেটমেন্ট/i.test(lower)) {
    actionType = 'auto_voucher';
    targetTab = 'bankImport';
    moduleLabelEn = 'Auto Voucher';
    moduleLabelBn = 'অটো ভাউচার';
  } else if (/\b(vouchers?)\b|ভাউচার/i.test(lower)) {
    targetTab = 'dashboard';
    openVouchersSection = true;
    moduleLabelEn = 'Vouchers';
    moduleLabelBn = 'ভাউচার';
  } else if (/\b(pod scanner|scanner|scan pod|pod)\b|পিওডি|স্ক্যানার/i.test(lower)) {
    targetTab = 'podScanner';
    moduleLabelEn = 'POD Scanner';
    moduleLabelBn = 'পিওডি স্ক্যানার';
  } else if (/\b(party directory|1000|directory)\b|পার্টি ডিরেক্টরি|সব পার্টি/i.test(lower)) {
    targetTab = 'partyDirectory';
    moduleLabelEn = 'Party Directory';
    moduleLabelBn = 'পার্টি ডিরেক্টরি';
  } else if (/\b(tally ledger|role ledger|all ledger|ledger)\b|ট্যালি লেজার|লেজার|হিসাব খাতা|স্টাফ লেজার/i.test(lower)) {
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
  } else if (/\b(dbf|housekeeping|backup)\b/i.test(lower)) {
    targetTab = 'backup';
    moduleLabelEn = 'Backup & Housekeeping';
    moduleLabelBn = 'ব্যাকআপ';
  } else if (/\b(gst|gstr)\b|জিএসটি/i.test(lower)) {
    targetTab = 'reports';
    reportSubTab = 'gstFilingHub';
    moduleLabelEn = 'GST Filing Hub';
    moduleLabelBn = 'জিএসটি রিপোর্ট';
  } else if (/\b(report|reports)\b|রিপোর্ট/i.test(lower)) {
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

  const filledCount = Object.keys(draftFields).length;

  const spokenReplyEn = targetTab
    ? `This ${moduleLabelEn} is open on your window.${
        draftFields.partyName ? ` Selected ${draftFields.partyName}.` : ''
      }${filledCount > 0 ? ` Populated ${filledCount} field(s).` : ''}`
    : targetBusinessMode
    ? `Switched to ${targetBusinessMode} division on your window.`
    : filledCount > 0
    ? `Populated ${filledCount} draft field(s). Please verify before manual Save.`
    : `Heard: "${transcript}".`;

  const spokenReplyBn = targetTab
    ? `আপনার উইন্ডোতে ${moduleLabelBn} খোলা হয়েছে।${
        draftFields.partyName ? ` পার্টি: ${draftFields.partyName}।` : ''
      }${filledCount > 0 ? ` ${filledCount}টি ঘর পূরণ করা হয়েছে।` : ''}`
    : targetBusinessMode
    ? `আপনার উইন্ডোতে ${targetBusinessMode} বিভাগ খোলা হয়েছে।`
    : filledCount > 0
    ? `${filledCount}টি ড্রাফট ঘর পূরণ করা হয়েছে।`
    : `শোনা হয়েছে: "${transcript}"।`;

  return {
    transcript,
    actionType,
    targetBusinessMode,
    targetTab,
    targetSubTab,
    targetDocKind,
    reportSubTab,
    openVouchersSection,
    draftFields,
    spokenReplyBn,
    spokenReplyEn,
  };
}

const VALID_SHEET_TABS = new Set<string>([
  'dashboard',
  'master',
  'lr',
  'allInOne',
  'billing',
  'billReceivedLedger',
  'lorryHire',
  'commission',
  'bankImport',
  'accounts',
  'reports',
  'mis',
  'podScanner',
  'partyDirectory',
  'roleLedgers',
  'backup',
  'settings',
  'staffAccess',
  'guide',
  'about',
]);

export async function resolveVoiceCommandWithGemini(params: {
  transcript: string;
  lang: VoiceLanguageChoice;
  activeTab: string;
  activeBusinessMode: BusinessMode;
  knownParties: string[];
  knownTrucks: string[];
  allowOnlineAi?: boolean;
}): Promise<VoiceCommandIntent> {
  const localIntent = parseVoiceCommandIntent(params.transcript, params.knownParties);

  // Use instant 0ms deterministic result if a concrete screen, lookup, print, or action matched
  const resolvedLocally = Boolean(
    localIntent.blockedAction ||
      localIntent.explicitPrintCopies ||
      localIntent.docNoQuery ||
      localIntent.ledgerLookupQuery ||
      localIntent.triggerSystemAction ||
      localIntent.targetTab ||
      localIntent.targetBusinessMode
  );
  if (resolvedLocally || params.allowOnlineAi === false) {
    return localIntent;
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const resp = await fetch('/api/ai/voice-route', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        transcript: params.transcript,
        lang: params.lang,
        activeTab: params.activeTab,
        activeBusinessMode: params.activeBusinessMode,
        knownParties: params.knownParties.slice(0, 60),
        knownTrucks: params.knownTrucks.slice(0, 30),
      }),
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!resp.ok) return localIntent;
    const json = (await resp.json()) as {
      ok?: boolean;
      data?: {
        actionType?: string;
        targetTab?: string;
        targetSubTab?: string;
        targetDocKind?: string;
        targetBusinessMode?: string;
        partyName?: string;
        docNo?: string;
        printImmediately?: boolean;
        fromCity?: string;
        toCity?: string;
        truckNo?: string;
        driverName?: string;
        freight?: string;
        weight?: string;
        packages?: string;
        goodsDesc?: string;
        ewayBillNo?: string;
        spokenReplyEn?: string;
        spokenReplyBn?: string;
      };
    };
    const d = json.data;
    if (!json.ok || !d) return localIntent;

    const mergedDraft: VoiceDraftFields = {
      ...localIntent.draftFields,
      ...(d.partyName ? { partyName: matchPartyNameForVoice(d.partyName, params.knownParties) } : {}),
      ...(d.fromCity ? { fromCity: d.fromCity } : {}),
      ...(d.toCity ? { toCity: d.toCity } : {}),
      ...(d.truckNo ? { truckNo: d.truckNo.replace(/\s+/g, '').toUpperCase() } : {}),
      ...(d.driverName ? { driverName: d.driverName } : {}),
      ...(d.freight ? { freight: d.freight } : {}),
      ...(d.weight ? { weight: d.weight } : {}),
      ...(d.packages ? { packages: d.packages } : {}),
      ...(d.goodsDesc ? { goodsDesc: d.goodsDesc } : {}),
      ...(d.ewayBillNo ? { ewayBillNo: d.ewayBillNo } : {}),
    };

    const validTab = d.targetTab && VALID_SHEET_TABS.has(d.targetTab)
      ? (d.targetTab as SheetTabId)
      : undefined;
    const validMode =
      d.targetBusinessMode === 'FTL' ||
      d.targetBusinessMode === 'LOGISTICS' ||
      d.targetBusinessMode === 'PTL' ||
      d.targetBusinessMode === 'COURIER'
        ? d.targetBusinessMode
        : undefined;
    const validDocKind =
      d.targetDocKind === 'Credit Note' ||
      d.targetDocKind === 'Debit Note' ||
      d.targetDocKind === 'Tax Invoice'
        ? d.targetDocKind
        : undefined;

    const action = d.actionType || '';
    const triggerSystemAction =
      action === 'backup_now' || action === 'run_cleaner' || action === 'project_report'
        ? action
        : undefined;
    const finalResultsView =
      d.targetSubTab === 'balanceSheet' || d.targetSubTab === 'incomeExp' || d.targetSubTab === 'trialBalance'
        ? d.targetSubTab
        : action === 'balance_sheet'
        ? 'balanceSheet'
        : undefined;

    return {
      transcript: params.transcript,
      actionType: action,
      targetTab: validTab,
      targetBusinessMode: validMode,
      targetSubTab: d.targetSubTab,
      targetDocKind: validDocKind,
      reportSubTab: action === 'balance_sheet' ? 'finalResults' : action === 'outstanding_report' ? 'partyOutstanding' : undefined,
      finalResultsView,
      ledgerLookupQuery:
        action === 'open_ledger' && mergedDraft.partyName ? mergedDraft.partyName : undefined,
      docNoQuery: action === 'view_or_print_doc' && d.docNo ? d.docNo : undefined,
      printDocRequested: Boolean(d.printImmediately),
      triggerSystemAction,
      usedGemini: true,
      draftFields: mergedDraft,
      spokenReplyEn: d.spokenReplyEn || localIntent.spokenReplyEn,
      spokenReplyBn: d.spokenReplyBn || localIntent.spokenReplyBn,
    };
  } catch {
    return localIntent;
  }
}
