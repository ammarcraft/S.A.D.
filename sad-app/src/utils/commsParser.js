export const USER_OWN_EMAIL = 'ammarkhan6211@gmail.com';

const EMAIL_GLOBAL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const NAME_ANGLE_EMAIL_RE = /^([^<\n]{1,80})<\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>$/;
const GENERIC_MSG_SUMMARY_RE =
  /^\d+\s+(?:unread|new)?\s*messages?(?:\s+from\s+\d+\s+(?:chats?|conversations?|contacts?))?$/i;

function normalizeLines(rawLines) {
  if (Array.isArray(rawLines)) {
    return rawLines.map((l) => String(l || '').trim()).filter(Boolean);
  }
  if (typeof rawLines === 'string') {
    return rawLines
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  return [];
}

const OTP_PHRASE_RE =
  /\b(?:otp|one[- ]?time\s+password|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|2fa|passcode|secret\s+code|is\s+your\s+code|code\s+is)\b|code\s*:/i;
const OTP_BLOCK_CONTEXT_RE =
  /\b(?:rs\.?|inr|usd|eur|prize|pool|seats?|members?|event|fest)\b|₹|\$/i;
const CURRENCY_AMT_RE = /(?:₹|\$|\b(?:rs\.?|inr|usd|eur))\s*\d[\d,.]*/gi;

export function isValidStrictOtpCandidate(codeStr, contextWindow = '') {
  const clean = String(codeStr || '').trim();
  if (!/^\d{4,8}$/.test(clean)) return false;
  const num = Number(clean);
  if (num >= 1990 && num <= 2039) return false;
  if (clean.endsWith('000')) return false;
  const cleanedWindow = String(contextWindow || '').replace(CURRENCY_AMT_RE, ' ');
  if (cleanedWindow && OTP_BLOCK_CONTEXT_RE.test(cleanedWindow)) return false;
  return true;
}

/**
 * Strict OTP classifier:
 * - Masks URLs, phone numbers, and currency sums (so e.g. Rs. 1500 doesn't poison adjacent OTP 994120)
 * - Requires an explicit OTP phrase within 40 characters of the 4-8 digit code
 * - Rejects WhatsApp groups, years (1990-2039), round thousands (000), and prize/currency/event numbers
 */
export function extractOtpCode(text, _strictKeyword = true, { isGroup = false, app = '' } = {}) {
  if (isGroup && String(app || '').toLowerCase() === 'whatsapp') return '';
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (String(app || '').toLowerCase() === 'whatsapp' && /(?:^|\s)~\s*[^:\n]{1,50}:/m.test(raw)) {
    return '';
  }

  const sanitized = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
    .replace(/\+\d[\d\s-]{7,15}\d/g, ' ')
    .replace(CURRENCY_AMT_RE, ' ');

  const digitRe = /\b(\d{4,8})\b/g;
  let m;
  while ((m = digitRe.exec(sanitized)) !== null) {
    const code = m[1];
    const start = Math.max(0, m.index - 40);
    const end = Math.min(sanitized.length, m.index + code.length + 40);
    const windowTxt = sanitized.slice(start, end);
    if (!OTP_PHRASE_RE.test(windowTxt)) continue;
    if (!isValidStrictOtpCandidate(code, windowTxt)) continue;
    return code;
  }
  return '';
}

/**
 * Gmail Notification Parser:
 * - Explicitly ignores user's own account email (ammarkhan6211@gmail.com) and android.subText.
 * - Extracts actual sender Name + Email, real Subject line (never "New Email" when text exists),
 *   and full unclipped notification preview across title, text, bigText, textLines, and summaryText.
 */
export function parseGmailNotification(raw = {}) {
  const title = String(raw.title || '').trim();
  const rawText = String(raw.text || '').trim();
  const body = String(raw.body || '').trim();
  const bigText = String(raw.bigText || '').trim();
  const summaryText = String(raw.summaryText || '').trim();
  const senderField = String(raw.sender || '').trim();
  const lines = normalizeLines(raw.textLines);

  // Intentionally EXCLUDE raw.emailOrSubText / android.subText (holds recipient account)
  const searchPool = [senderField, title, rawText, bigText, ...lines, body, summaryText].filter(Boolean);

  let senderEmail = '';
  let senderName = '';

  for (const chunk of searchPool) {
    const chunkLines = chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of chunkLines) {
      const angle = line.match(NAME_ANGLE_EMAIL_RE);
      if (angle) {
        const candidateEmail = angle[2].trim().toLowerCase();
        if (candidateEmail !== USER_OWN_EMAIL) {
          senderEmail = candidateEmail;
          senderName = angle[1].replace(/^from:\s*/i, '').replace(/["']/g, '').trim();
          break;
        }
      }
      const matches = line.match(EMAIL_GLOBAL_RE) || [];
      for (const em of matches) {
        const lower = em.toLowerCase();
        if (lower !== USER_OWN_EMAIL) {
          senderEmail = lower;
          const before = line.split(em)[0].replace(/^from:\s*/i, '').replace(/[<>"'()\-:]/g, '').trim();
          if (before && before.length >= 2) {
            senderName = before;
          }
          break;
        }
      }
      if (senderEmail) break;
    }
    if (senderEmail) break;
  }

  if (!senderName) {
    const rawCandidate = senderField || title;
    if (rawCandidate && !rawCandidate.toLowerCase().includes(USER_OWN_EMAIL)) {
      const cleaned = rawCandidate.replace(/<[^>]+>/g, '').trim();
      senderName = cleaned || senderEmail || 'Gmail Sender';
    } else if (lines.length > 0 && !lines[0].toLowerCase().includes(USER_OWN_EMAIL)) {
      senderName = lines[0].split(':')[0].trim() || senderEmail || 'Gmail Sender';
    } else {
      senderName = senderEmail || 'Gmail Sender';
    }
  }

  const isOwnOrSender = (cand) => {
    const c = String(cand || '').trim();
    if (!c) return true;
    const low = c.toLowerCase();
    if (low === USER_OWN_EMAIL || low === senderName.toLowerCase()) return true;
    if (/^new email$/i.test(c) || /^\d+\s+(?:unread\s+)?messages?$/i.test(c)) return true;
    return false;
  };

  let subject = String(raw.subject || '').trim();
  if (/^new email$/i.test(subject)) subject = '';
  const bLines = bigText ? bigText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  const bodyLines = body ? body.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  let preview = bigText || body || rawText;

  if (!subject) {
    if (bLines.length >= 2) {
      const firstBig = bLines[0].replace(EMAIL_GLOBAL_RE, '').replace(/[<>]/g, '').trim();
      if (!isOwnOrSender(firstBig)) {
        subject = firstBig;
        preview = bLines.slice(1).join('\n');
      }
    }
    if (!subject && lines.length >= 1) {
      for (const l of lines) {
        const cleanL = l.replace(EMAIL_GLOBAL_RE, '').replace(/[<>]/g, '').trim();
        if (!isOwnOrSender(cleanL) && !/^from:\s*/i.test(l)) {
          subject = cleanL;
          break;
        }
      }
    }
    if (!subject && rawText && !isOwnOrSender(rawText)) {
      subject = rawText.split(/\r?\n/)[0].trim();
      if (bigText && bigText !== rawText) {
        preview = bigText;
      } else if (body && body !== rawText) {
        preview = body;
      }
    }
    if (!subject && bodyLines.length >= 2 && !isOwnOrSender(bodyLines[0])) {
      subject = bodyLines[0];
      preview = bodyLines.slice(1).join('\n');
    }
    if (!subject && bLines.length === 1 && !isOwnOrSender(bLines[0])) {
      subject = bLines[0];
    }
    if (!subject && summaryText && !isOwnOrSender(summaryText)) {
      subject = summaryText;
    }
    if (!subject && title && !isOwnOrSender(title)) {
      subject = title;
    }
    if (!subject) {
      const firstPreviewLine = String(preview || '').split(/\r?\n/)[0].trim();
      subject = (firstPreviewLine ? firstPreviewLine.slice(0, 96) : '') || senderName || 'Gmail Message';
    }
  } else if (bLines.length >= 2 && bLines[0].toLowerCase() === subject.toLowerCase()) {
    preview = bLines.slice(1).join('\n');
  }

  if (!preview || preview.toLowerCase() === USER_OWN_EMAIL) {
    preview = lines.slice(1).join('\n') || body || rawText || subject;
  }

  const displaySender = senderEmail && senderName !== senderEmail
    ? `${senderName} <${senderEmail}>`
    : senderName || senderEmail;

  const otp = extractOtpCode(`${subject} ${preview}`, true);

  return {
    sender: senderName,
    senderEmail: senderEmail || '',
    displaySender,
    subject,
    to: USER_OWN_EMAIL,
    body: preview,
    fullBody: preview,
    otp,
  };
}

export const NOTI_CONTENT_CACHE_KEY = '@sad_noti_content_cache';
export const NOTI_DEDUP_MAX_ENTRIES = 2000;
export const NOTI_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export function normalizeNotiSegment(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Pure content-based notification deduplication key (excludes postTime / receive minute):
 * normalize(app) + "|" + normalize(contactOrGroup) + "|" + normalize(senderIfGroup) + "|" + normalize(messageText)
 */
export function computeNotiDedupKey(raw = {}) {
  const appNorm = normalizeNotiSegment(raw.app) || 'messages';
  const contactOrGroup = normalizeNotiSegment(
    raw.compartmentTitle || raw.groupName || raw.sender || raw.senderEmail || ''
  );
  const senderIfGroup = raw.isGroup ? normalizeNotiSegment(raw.sender || '') : '';
  const msgRaw =
    appNorm === 'gmail'
      ? `${raw.subject || ''} ${raw.body || raw.summary || ''}`.trim() ||
        raw.body ||
        raw.summary ||
        raw.subject ||
        raw.title ||
        ''
      : raw.body || raw.summary || raw.subject || raw.title || '';
  const msgNorm = normalizeNotiSegment(msgRaw);
  return `${appNorm}|${contactOrGroup}|${senderIfGroup}|${msgNorm}`;
}

export function createNotiDedupCache({
  storage = null,
  storageKey = NOTI_CONTENT_CACHE_KEY,
  maxEntries = NOTI_DEDUP_MAX_ENTRIES,
  ttlMs = NOTI_DEDUP_TTL_MS,
} = {}) {
  const cache = new Map();
  let hydrated = !storage;
  let hydratePromise = null;

  const pruneAndCap = (nowMs) => {
    for (const [k, ts] of cache.entries()) {
      if (typeof ts !== 'number' || nowMs - ts >= ttlMs) {
        cache.delete(k);
      }
    }
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  };

  const persist = () => {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      const snapshot = Array.from(cache.entries()).slice(-maxEntries);
      Promise.resolve(storage.setItem(storageKey, JSON.stringify(snapshot))).catch(() => {});
    } catch (_e) {}
  };

  const hydrate = async () => {
    if (hydrated || !storage || typeof storage.getItem !== 'function') {
      hydrated = true;
      return cache.size;
    }
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        const raw = await storage.getItem(storageKey);
        const now = Date.now();
        if (raw) {
          const parsed = JSON.parse(raw);
          const entries = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object'
            ? Object.entries(parsed)
            : [];
          for (const item of entries) {
            if (!Array.isArray(item) || item.length < 2) continue;
            const k = String(item[0] || '');
            const ts = Number(item[1]?.firstSeenAt ?? item[1]) || 0;
            if (k && ts > 0 && now - ts < ttlMs) {
              cache.set(k, ts);
            }
          }
          pruneAndCap(now);
        }
      } catch (_e) {}
      hydrated = true;
      hydratePromise = null;
      return cache.size;
    })();
    return hydratePromise;
  };

  const checkAndRecordSync = (payload = {}, nowMs = Date.now()) => {
    const dedupKey = String(payload.dedupKey || computeNotiDedupKey(payload));
    const existingTs = cache.get(dedupKey);
    if (typeof existingTs === 'number' && nowMs - existingTs < ttlMs) {
      return { accepted: false, duplicate: true, dedupKey, firstSeenAt: existingTs };
    }
    if (existingTs !== undefined) {
      cache.delete(dedupKey);
    }
    cache.set(dedupKey, nowMs);
    pruneAndCap(nowMs);
    persist();
    return { accepted: true, duplicate: false, dedupKey, firstSeenAt: nowMs };
  };

  const checkAndRecord = async (payload = {}, nowMs = Date.now()) => {
    if (!hydrated) {
      await hydrate();
    }
    return checkAndRecordSync(payload, nowMs);
  };

  const filterBatchEventsSync = (events = [], _nowMs = Date.now()) => {
    const list = Array.isArray(events) ? events : [];
    const seenInBatch = new Set();
    const callsById = new Map();
    const out = [];
    for (const ev of list) {
      if (!ev || typeof ev !== 'object') continue;
      const evType = String(ev.type || ev.action || '').toUpperCase();
      const isCall =
        ev.app === 'phone' ||
        Boolean(ev.callSource) ||
        ['RINGING', 'OFFHOOK', 'IDLE', 'MISSED', 'INCOMING', 'OUTGOING', 'ENDED', 'CALL_EVENT', 'CALL_STARTED', 'CALL_ENDED'].includes(evType);
      if (isCall) {
        if (evType === 'CALL_STARTED' || ev.callState === 'RINGING' || ev.callState === 'OFFHOOK') {
          continue;
        }
        const cid = String(ev.callId || ev.id || '').trim();
        if (cid) {
          const prev = callsById.get(cid);
          if (prev && (prev.durationSec || 0) >= (ev.durationSec || 0) && prev.duration && prev.duration !== '00m 00s') {
            continue;
          }
          callsById.set(cid, ev);
        }
        out.push(ev);
        continue;
      }
      const isNoti = evType === 'NOTI_EVENT' || evType === 'NOTIF_SYNC';
      if (!isNoti) {
        out.push(ev);
        continue;
      }
      const key = String(ev.dedupKey || computeNotiDedupKey(ev));
      if (seenInBatch.has(key)) continue;
      seenInBatch.add(key);
      out.push({ ...ev, dedupKey: key });
    }
    if (callsById.size === 0) return out;
    const emittedCalls = new Set();
    return out.filter((ev) => {
      const cid = String(ev.callId || ev.id || '').trim();
      if (!cid || !callsById.has(cid)) return true;
      if (ev !== callsById.get(cid) || emittedCalls.has(cid)) return false;
      emittedCalls.add(cid);
      return true;
    });
  };

  const clear = async () => {
    cache.clear();
    if (storage && typeof storage.removeItem === 'function') {
      try {
        await storage.removeItem(storageKey);
      } catch (_e) {}
    }
  };

  return {
    hydrate,
    checkAndRecordSync,
    checkAndRecord,
    filterBatchEventsSync,
    clear,
    size: () => cache.size,
  };
}

export function computeNotiFingerprint(app = 'messages', contactOrGroup = '', text = '', sourceTs = 0, extra = {}) {
  const appNorm = normalizeNotiSegment(app) || 'messages';
  const normContact = normalizeNotiSegment(contactOrGroup);
  const normText = normalizeNotiSegment(text);
  const tsNum = Number(sourceTs) || 0;
  const baseKey = `${appNorm}|${normContact}|${normText}`;
  const dedupKey = computeNotiDedupKey({
    app: appNorm,
    compartmentTitle: contactOrGroup,
    sender: extra?.sender || contactOrGroup,
    isGroup: Boolean(extra?.isGroup),
    subject: extra?.subject || '',
    body: text,
  });
  return {
    fp: `${baseKey}|${tsNum}`,
    baseKey,
    dedupKey,
    normContact,
    normText,
    sourceTs: tsNum,
  };
}

function buildSingleMessagingResult(raw, appKey, actualSenderRaw, actualTextRaw, msgTsRaw) {
  const title = String(raw.title || '').trim();
  const body = String(raw.body || '').trim();
  const bigText = String(raw.bigText || '').trim();
  const convTitle = String(raw.conversationTitle || '').trim();

  let actualSender = String(actualSenderRaw || '').trim();
  const actualText = String(actualTextRaw || '').trim();

  if (!actualSender) {
    actualSender = convTitle || String(raw.sender || title || raw.emailOrSubText || 'Contact').trim();
  }

  const isSummaryOnly =
    GENERIC_MSG_SUMMARY_RE.test(actualText) ||
    (!actualText && GENERIC_MSG_SUMMARY_RE.test(body) && !bigText);

  if (isSummaryOnly || !actualText) {
    return null;
  }

  // Group chat detection: isGroupConversation, distinct conversationTitle, or "GroupName: SenderName"
  let isGroup = Boolean(raw.isGroupConversation);
  let groupName = '';
  const cleanConvTitle = convTitle.replace(/\s*\(\d+\s+(?:unread\s+)?messages?\)$/i, '').trim();
  if (cleanConvTitle && actualSender && cleanConvTitle.toLowerCase() !== actualSender.toLowerCase()) {
    isGroup = true;
    groupName = cleanConvTitle;
  } else if (title.includes(':')) {
    const tIdx = title.indexOf(':');
    const leftGroup = title.slice(0, tIdx).replace(/\s*\(\d+\s+(?:unread\s+)?messages?\)$/i, '').trim();
    const rightSender = title.slice(tIdx + 1).trim();
    if (leftGroup && rightSender && leftGroup.length <= 50 && rightSender.length <= 40) {
      isGroup = true;
      groupName = leftGroup;
      if (actualSender === title || !actualSender || actualSender === 'Contact') {
        actualSender = rightSender;
      }
    }
  } else if (isGroup && cleanConvTitle) {
    groupName = cleanConvTitle;
  }

  if (isGroup && actualSender.includes(':') && groupName) {
    const sIdx = actualSender.indexOf(':');
    if (sIdx > 0 && actualSender.slice(0, sIdx).trim().toLowerCase() === groupName.toLowerCase()) {
      actualSender = actualSender.slice(sIdx + 1).trim() || actualSender;
    }
  }

  const compartmentTitle = isGroup ? (groupName || cleanConvTitle || title) : actualSender;
  const hasGroupTilde =
    /(?:^|\s)~\s*[^:\n]{1,50}:/m.test(actualText) || /(?:^|\s)~\s*[^:\n]{1,50}:/m.test(title);
  const blockWaGroupOtp = appKey === 'whatsapp' && (isGroup || hasGroupTilde || Boolean(raw.isGroupConversation));
  const otp = blockWaGroupOtp
    ? ''
    : extractOtpCode(`${title} ${actualText}`, true, { isGroup, app: appKey });
  const sourceTs = Number(msgTsRaw) || Number(raw.sourceTimestamp) || Number(raw.when) || Number(raw.postTime) || Number(raw.timestamp) || Date.now();
  const fpInfo = computeNotiFingerprint(appKey, compartmentTitle, actualText, sourceTs, {
    isGroup,
    sender: actualSender,
  });

  return {
    sender: actualSender,
    senderEmail: '',
    isGroup,
    groupName: isGroup ? (groupName || cleanConvTitle || title) : '',
    compartmentTitle,
    subject: isGroup ? (groupName || cleanConvTitle) : (convTitle && convTitle !== actualSender ? convTitle : ''),
    body: actualText,
    otp,
    sourceTimestamp: sourceTs,
    fingerprint: fpInfo.fp,
    baseKey: fpInfo.baseKey,
    dedupKey: fpInfo.dedupKey,
  };
}

/**
 * Extracts individual MessagingStyle / textLines items so each message line keeps its own sender & timestamp.
 */
export function parseMessagingNotificationLines(raw = {}, appKey = 'messages') {
  const title = String(raw.title || '').trim();
  const body = String(raw.body || '').trim();
  const bigText = String(raw.bigText || '').trim();
  const convTitle = String(raw.conversationTitle || '').trim();
  const lines = normalizeLines(raw.textLines);
  const fallbackTs = Number(raw.sourceTimestamp) || Number(raw.when) || Number(raw.postTime) || Number(raw.timestamp) || Date.now();

  let styleMessages = Array.isArray(raw.messages) ? raw.messages : [];
  if (styleMessages.length === 0 && typeof raw.messagingStyleJson === 'string' && raw.messagingStyleJson.trim()) {
    try {
      const parsed = JSON.parse(raw.messagingStyleJson);
      if (Array.isArray(parsed)) styleMessages = parsed;
    } catch (_e) {}
  }

  const out = [];
  if (styleMessages.length > 0) {
    for (const m of styleMessages) {
      const msgText = String(m?.text || '').trim();
      if (!msgText) continue;
      const msgSender = String(m?.sender || convTitle || title || raw.sender || '').trim();
      const msgTs = Number(m?.timestamp) || fallbackTs;
      const built = buildSingleMessagingResult(raw, appKey, msgSender, msgText, msgTs);
      if (built) out.push(built);
    }
    if (out.length > 0) return out;
  }

  const candidateLines = lines.filter((l) => !GENERIC_MSG_SUMMARY_RE.test(l));
  if (candidateLines.length > 0) {
    for (let idx = 0; idx < candidateLines.length; idx++) {
      const line = candidateLines[idx];
      let lineSender = '';
      let lineText = line;
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && colonIdx < 36) {
        lineSender = line.slice(0, colonIdx).trim();
        lineText = line.slice(colonIdx + 1).trim();
      }
      const built = buildSingleMessagingResult(raw, appKey, lineSender, lineText, fallbackTs);
      if (built) out.push(built);
    }
    if (out.length > 0) return out;
  }

  if (Boolean(raw.isGroupSummary) && styleMessages.length === 0 && candidateLines.length === 0) {
    return [];
  }

  const fallbackText = bigText || body;
  const built = buildSingleMessagingResult(raw, appKey, '', fallbackText, fallbackTs);
  return built ? [built] : [];
}

/**
 * Parses Google Messages (MessagingStyle) & WhatsApp payloads:
 * - Filters out generic summary notifications ("2 new messages") unless concrete entries exist
 * - Extracts MessagingStyle messages / textLines / bigText cleanly + detects 4-8 digit OTPs
 */
export function parseMessagingNotification(raw = {}, appKey = 'messages') {
  const list = parseMessagingNotificationLines(raw, appKey);
  if (list.length === 0) return null;
  return list[list.length - 1];
}

/**
 * Generates an on-device structured Call Summary (`tldr` + bullet `highlights`).
 */
export function summarizeCallTranscript(turns = [], callerName = 'Caller', duration = '00m 00s') {
  const cleanTurns = (Array.isArray(turns) ? turns : []).filter((t) => String(t?.text || '').trim());
  if (cleanTurns.length === 0) {
    return {
      tldr: `Call with ${callerName} (${duration}). No speech transcript captured.`,
      highlights: [`Duration: ${duration}`, 'Enable Speakerphone or Live Caption for automatic transcript capture.'],
    };
  }

  const callerLines = [];
  const meLines = [];
  const actionItems = [];
  const actionRe = /\b(will|call back|send|meet|tomorrow|today|tonight|bring|buy|check|remind|reach|eta|at \d|pm|am|ok|done|confirmed|address|otp|code)\b/i;

  for (const t of cleanTurns) {
    const txt = String(t.text).trim();
    const isMe = t.sender === 'ME' || String(t.speaker || '').toUpperCase() === 'YOU' || String(t.speaker || '').toLowerCase() === 'ammar';
    if (isMe) meLines.push(txt);
    else callerLines.push(txt);
    if (actionRe.test(txt) && actionItems.length < 4) {
      actionItems.push(`${isMe ? 'You' : callerName}: ${txt}`);
    }
  }

  const firstCaller = callerLines[0] || '';
  const lastMe = meLines[meLines.length - 1] || '';
  const lastTurn = cleanTurns[cleanTurns.length - 1]?.text || '';
  const tldr = firstCaller
    ? `${callerName} (${duration}): ${firstCaller}${meLines.length > 0 ? ` — You: ${lastMe}` : ''}`
    : lastMe
    ? `Call with ${callerName} (${duration}) — You: ${lastMe}`
    : `Call with ${callerName} (${duration}): ${lastTurn}`;

  const highlights = [...actionItems];
  for (const t of cleanTurns) {
    if (highlights.length >= 4) break;
    const isMe = t.sender === 'ME' || String(t.speaker || '').toUpperCase() === 'YOU' || String(t.speaker || '').toLowerCase() === 'ammar';
    const bullet = `${isMe ? 'You' : callerName}: ${String(t.text).trim()}`;
    if (!highlights.includes(bullet)) highlights.push(bullet);
  }

  return {
    tldr: tldr.length > 160 ? `${tldr.slice(0, 157)}...` : tldr,
    highlights: highlights.slice(0, 4),
  };
}

const PHONE_EXTRACT_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,6}/g;
const WA_CALL_TRIGGER_RE = /\b(?:incoming|ongoing|outgoing|missed)?\s*(?:voice|video)\s+call\b|\bcalling\.{0,3}$/i;
const DIALER_BOILERPLATE_RE = /^(?:incoming\s+call|ongoing\s+call|missed\s+call|outgoing\s+call|dialing|dialing\.{0,3}|calling|calling\.{0,3}|ringing|ringing\.{0,3}|call\s+ended|end\s+call|call\s+in\s+progress|wi-?fi\s+calling|hd\s+voice|mobile|speaker|hold|sim\s*[12]|truecaller|google\s+dialer|phone|verified\s+caller|caller\s+id|potential\s+spam|suspected\s+spam|spam|voice\s+call|video\s+call|unsaved\s+caller\s*id)$/i;

export function normalizePhone10(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function extractPhoneNumber(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const matches = raw.match(PHONE_EXTRACT_RE) || [];
  for (const m of matches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) {
      return m.replace(/\s+/g, ' ').trim();
    }
  }
  return '';
}

function cleanCallerLabelCandidate(text, numberStr) {
  let s = String(text || '').trim();
  if (!s) return '';
  if (numberStr) {
    s = s.replace(numberStr, ' ');
    const norm10 = normalizePhone10(numberStr);
    if (norm10) {
      s = s.replace(new RegExp(norm10.split('').join('[\\s.-]*'), 'g'), ' ');
    }
  }
  s = s
    .replace(/(?:incoming|ongoing|missed)\s+(?:voice|video)?\s*call(?:\s+from)?/gi, ' ')
    .replace(/\b(?:whatsapp|truecaller|caller\s*id|identified\s+by\s+truecaller)\b/gi, ' ')
    .replace(/^[•|:\-\s]+|[•|:\-\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || DIALER_BOILERPLATE_RE.test(s) || s.replace(/\D/g, '').length >= 7) {
    return '';
  }
  return s;
}

export const DIALER_STATUS_WORDS_RE = DIALER_BOILERPLATE_RE;

export function normalizeContactNameKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function isGenericCallLabel(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length < 2) return true;
  if (DIALER_BOILERPLATE_RE.test(s)) return true;
  if (/^(?:unknown|unknown id|private|blocked|no caller id|withheld|restricted|anonymous|active call|calling|dialing|ongoing call)$/i.test(s)) {
    return true;
  }
  return false;
}

/**
 * Resolves a saved contact by normalized phone number FIRST, or by normalized display name
 * (for carrier-masked / outgoing calls where Android telephony passes empty number).
 * Returns { displayName, number, matchedByName } or null if not found.
 */
export function lookupSavedContactMatch(
  contactsByNumber,
  contactsByName,
  { number = '', nameCandidates = [] } = {}
) {
  const norm10 = normalizePhone10(number);
  if (norm10 && contactsByNumber && typeof contactsByNumber.get === 'function') {
    const foundByNum = contactsByNumber.get(norm10);
    if (foundByNum) {
      return { displayName: foundByNum, number: number || norm10, matchedByName: false };
    }
  }
  if (contactsByName && typeof contactsByName.get === 'function') {
    for (const cand of Array.isArray(nameCandidates) ? nameCandidates : [nameCandidates]) {
      if (isGenericCallLabel(cand)) continue;
      const key = normalizeContactNameKey(cand);
      if (!key || (normalizePhone10(key) && key.replace(/\D/g, '').length >= 7)) continue;
      const exact = contactsByName.get(key);
      if (exact) {
        return {
          displayName: exact.displayName || String(cand).trim(),
          number: exact.number || number || '',
          matchedByName: true,
        };
      }
      // Fallback: unambiguous whole-word / prefix match when full contact entry includes last name
      const prefixMatches = [];
      for (const [k, entry] of contactsByName.entries()) {
        if (k === key || k.startsWith(`${key} `) || key.startsWith(`${k} `)) {
          prefixMatches.push(entry);
        }
      }
      if (prefixMatches.length === 1) {
        return {
          displayName: prefixMatches[0].displayName,
          number: prefixMatches[0].number || number || '',
          matchedByName: true,
        };
      }
    }
  }
  return null;
}

/**
 * Extracts registered Caller ID name + phone number from Google Dialer / Android InCallUI / Truecaller notifications.
 */
export function parseCallerIdNotification(ev = {}) {
  const title = String(ev.title || ev.sender || '').trim();
  const text = String(ev.text || '').trim();
  const bigText = String(ev.bigText || '').trim();
  const body = String(ev.body || '').trim();
  const subText = String(ev.subText || ev.emailOrSubText || '').trim();
  const convTitle = String(ev.conversationTitle || '').trim();
  const lines = normalizeLines(ev.textLines);

  const pool = [title, text, bigText, body, subText, convTitle, ...lines].filter(Boolean);
  let number = '';
  for (const chunk of pool) {
    number = extractPhoneNumber(chunk);
    if (number) break;
  }

  let registeredName = '';
  for (const chunk of [title, convTitle, text, ...lines, bigText, body, subText]) {
    const cleaned = cleanCallerLabelCandidate(chunk, number);
    if (cleaned && cleaned.length >= 2) {
      registeredName = cleaned;
      break;
    }
  }

  if (!number && !registeredName) return null;
  return { number, registeredName, callerName: registeredName };
}

/**
 * Detects WhatsApp Voice & Video call notifications (com.whatsapp / com.whatsapp.w4b).
 * Matches notification category === 'call' OR title/text matching Incoming/Ongoing/Missed Voice/Video Call.
 */
export function parseWhatsAppCallNotification(ev = {}, isRemoved = false) {
  const pkg = String(ev.packageName || ev.app || '').toLowerCase();
  if (pkg && !pkg.includes('whatsapp')) return null;

  const category = String(ev.category || '').toLowerCase();
  const title = String(ev.title || ev.sender || '').trim();
  const bigText = String(ev.bigText || '').trim();
  const body = String(ev.body || '').trim();
  const subText = String(ev.emailOrSubText || '').trim();
  const convTitle = String(ev.conversationTitle || '').trim();
  const lines = normalizeLines(ev.textLines);

  const combined = [title, bigText, body, subText, convTitle, ...lines].filter(Boolean).join(' ');
  const triggerMatch = combined.match(WA_CALL_TRIGGER_RE);
  if (category !== 'call' && !triggerMatch) {
    return null;
  }

  const callMedia = /video/i.test(combined) ? 'VIDEO' : 'VOICE';
  let status = 'RINGING';
  let callType = 'INCOMING';
  if (isRemoved) {
    status = /missed/i.test(combined) ? 'MISSED' : 'ENDED';
    callType = /missed/i.test(combined) ? 'MISSED' : 'INCOMING';
  } else if (/missed/i.test(combined)) {
    status = 'MISSED';
    callType = 'MISSED';
  } else if (/ongoing|in\s+progress|active|tap\s+to\s+return/i.test(combined)) {
    status = 'OFFHOOK';
    callType = /outgoing|calling/i.test(combined) ? 'OUTGOING' : 'INCOMING';
  } else if (/calling|dialing|outgoing/i.test(combined)) {
    status = 'OFFHOOK';
    callType = 'OUTGOING';
  }

  const number = extractPhoneNumber(combined);
  let callerName = '';
  for (const chunk of [convTitle, title, ...lines, bigText, body]) {
    const cleaned = cleanCallerLabelCandidate(chunk, number);
    if (cleaned && cleaned.length >= 2) {
      callerName = cleaned;
      break;
    }
  }

  return {
    status,
    callType,
    callSource: 'WHATSAPP_CALL',
    callMedia,
    callerName: callerName || number || 'WhatsApp Caller',
    number,
    registeredName: callerName || (number ? `WhatsApp (${number})` : 'WhatsApp Call'),
    isDetectedByName: Boolean(callerName),
    timestamp: Number(ev.timestamp) || Date.now(),
  };
}

const GENERIC_CALLER_SET = new Set([
  '',
  'unknown',
  'unknown id',
  'unsaved caller',
  'unsaved caller id',
  'incoming caller',
  'active call',
  'private number',
  'private / unsaved number',
  'carrier registered id',
  'active line',
  'active voice line',
  'whatsapp caller',
  'whatsapp call',
  'voice line',
  'truecaller',
  'dialer',
]);

export function isGenericCallerName(name) {
  const low = String(name || '').trim().toLowerCase();
  if (!low || GENERIC_CALLER_SET.has(low)) return true;
  const digitsOnly = low.replace(/[\s+\-()]/g, '');
  if (digitsOnly.length >= 7 && /^\d+$/.test(digitsOnly)) return true;
  return false;
}

export function formatShortCallTimestamp(tsMs) {
  const d = new Date(Number(tsMs) || Date.now());
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Merges a call record into a grouped list of contacts (combining SIM & WhatsApp logs under one contact).
 */
export function upsertCallContactGroup(existingGroups = [], record = {}) {
  const list = Array.isArray(existingGroups) ? existingGroups.map((g) => ({ ...g, logs: [...(g.logs || [])] })) : [];
  const rawNumber = String(record.number || record.phoneNumber || extractPhoneNumber(record.registeredName || '') || '').trim();
  const norm10 = normalizePhone10(rawNumber);
  const rawSaved = String(record.savedName || record.sender || '').trim();
  const rawReg = String(record.registeredName || record.senderEmail || '').trim();
  const hasRealSavedName = !isGenericCallerName(rawSaved);
  const effectiveName = rawSaved || rawNumber || rawReg || 'Private Number';
  const callSource = record.callSource === 'WHATSAPP_CALL' ? 'WHATSAPP_CALL' : 'SIM_CALL';
  const callMedia = record.callMedia === 'VIDEO' ? 'VIDEO' : 'VOICE';
  const ts = Number(record.timestamp) || Date.now();
  const timeLabel = record.time || formatShortCallTimestamp(ts);

  let matchIdx = -1;
  if (norm10) {
    matchIdx = list.findIndex((g) => g.norm10 && g.norm10 === norm10);
  }
  if (matchIdx === -1 && hasRealSavedName) {
    const targetLower = rawSaved.toLowerCase();
    matchIdx = list.findIndex((g) => !isGenericCallerName(g.savedName) && g.savedName.toLowerCase() === targetLower);
  }

  const sessId = record.callId || record.id || `call_${ts}`;
  const logEntry = {
    id: record.id || sessId,
    callId: sessId,
    callState: record.callState || 'IDLE',
    callType: record.callType || 'INCOMING',
    callSource,
    callMedia,
    duration: record.duration || '00m 00s',
    time: timeLabel,
    timestamp: ts,
    callChat: Array.isArray(record.callChat) ? record.callChat : Array.isArray(record.turns) ? record.turns : [],
    callSummary: record.callSummary || null,
    offlineSynced: Boolean(record.offlineSynced),
  };

  if (matchIdx >= 0) {
    const target = list[matchIdx];
    if (norm10 && !target.norm10) target.norm10 = norm10;
    if (rawNumber && !target.number) target.number = rawNumber;
    if (hasRealSavedName && (isGenericCallerName(target.savedName) || target.isUnsaved)) {
      target.savedName = rawSaved;
    }
    if (rawReg && !isGenericCallerName(rawReg)) {
      target.registeredName = rawReg;
    }
    if (record.isUnsaved === false) {
      target.isUnsaved = false;
    } else if (typeof target.isUnsaved !== 'boolean') {
      target.isUnsaved = Boolean(record.isUnsaved);
    }

    const existingLogIdx = target.logs.findIndex(
      (l) => (logEntry.callId && l.callId === logEntry.callId) || (logEntry.id && l.id === logEntry.id)
    );
    if (existingLogIdx >= 0) {
      target.logs[existingLogIdx] = {
        ...target.logs[existingLogIdx],
        ...logEntry,
        callChat: logEntry.callChat.length >= (target.logs[existingLogIdx].callChat || []).length
          ? logEntry.callChat
          : target.logs[existingLogIdx].callChat,
      };
    } else {
      target.logs.unshift(logEntry);
    }
    target.logs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    target.lastCallAt = target.logs[0]?.timestamp || ts;
    target.lastCallTime = target.logs[0]?.time || timeLabel;
  } else {
    list.unshift({
      key: (record.isUnsaved && (rawNumber || norm10)) ? (rawNumber || norm10) : effectiveName,
      savedName: effectiveName,
      registeredName: rawReg || rawNumber || 'Caller ID',
      number: rawNumber,
      norm10,
      isUnsaved: Boolean(record.isUnsaved),
      lastCallAt: ts,
      lastCallTime: timeLabel,
      logs: [logEntry],
    });
  }

  list.sort((a, b) => (b.lastCallAt || 0) - (a.lastCallAt || 0));
  return list.slice(0, 120);
}

export function renameCallContactGroup(existingGroups = [], contactKey = '', number = '', newName = '') {
  const cleanName = String(newName || '').trim();
  if (!cleanName) return existingGroups;
  const targetNorm = normalizePhone10(number || contactKey);
  return (Array.isArray(existingGroups) ? existingGroups : []).map((g) => {
    const matches =
      (contactKey && g.key === contactKey) ||
      (targetNorm && g.norm10 && g.norm10 === targetNorm);
    if (!matches) return g;
    return {
      ...g,
      savedName: cleanName,
      isUnsaved: false,
    };
  });
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatFullNotiDateTime(tsMs) {
  const d = new Date(Number(tsMs) || Date.now());
  const day = d.getDate();
  const mon = SHORT_MONTHS[d.getMonth()] || 'Jan';
  const yr = d.getFullYear();
  const h24 = d.getHours();
  const ap = h24 >= 12 ? 'pm' : 'am';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${day} ${mon} ${yr}, ${h12}:${mins} ${ap}`;
}

const BASE64_RAW_RE = /^[A-Za-z0-9+/=\r\n]{24,}$/;

export function normalizeAvatarDataUri(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.startsWith('data:image/')) return clean;
  if (
    clean.startsWith('http://') ||
    clean.startsWith('https://') ||
    clean.startsWith('file://') ||
    clean.startsWith('content://')
  ) {
    return clean;
  }
  const stripped = clean.replace(/\s+/g, '');
  if (BASE64_RAW_RE.test(stripped)) {
    return `data:image/png;base64,${stripped}`;
  }
  return '';
}

export function formatDayHeaderLabel(tsMs, nowMs = Date.now()) {
  const d = new Date(Number(tsMs) || nowMs);
  const now = new Date(nowMs);
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const itemMid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((todayMid - itemMid) / 86400000);
  const baseDate = `${d.getDate()} ${SHORT_MONTHS[d.getMonth()] || 'Jan'} ${d.getFullYear()}`;
  if (diffDays === 0) return `Today • ${baseDate}`;
  if (diffDays === 1) return `Yesterday • ${baseDate}`;
  return baseDate;
}

/**
 * Groups notifications chronologically (oldest day on top -> newest day at bottom;
 * oldest message on top -> newest message at bottom inside each day).
 */
export function groupNotificationsByDay(items = [], nowMs = Date.now()) {
  const sorted = [...(Array.isArray(items) ? items : [])].sort((a, b) => {
    const tA = Number(a?.sourceTimestamp) || Number(a?.timestamp) || 0;
    const tB = Number(b?.sourceTimestamp) || Number(b?.timestamp) || 0;
    return tA - tB;
  });
  const byDay = new Map();
  for (const it of sorted) {
    const ts = Number(it?.sourceTimestamp) || Number(it?.timestamp) || nowMs;
    const d = new Date(ts);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!byDay.has(key)) {
      byDay.set(key, {
        dayKey: key,
        dayLabel: formatDayHeaderLabel(ts, nowMs),
        items: [],
      });
    }
    byDay.get(key).items.push(it);
  }
  return Array.from(byDay.values());
}

/**
 * Groups incoming/offline-synced notifications under Individual Contact OR Group Chat compartments.
 */
export function upsertNotificationGroup(existingByApp = {}, payload = {}) {
  const appKey = ['whatsapp', 'gmail', 'messages'].includes(String(payload.app || '').toLowerCase())
    ? String(payload.app).toLowerCase()
    : 'messages';
  const nextRoot = {
    whatsapp: { ...(existingByApp.whatsapp || {}) },
    gmail: { ...(existingByApp.gmail || {}) },
    messages: { ...(existingByApp.messages || {}) },
  };
  const bucket = nextRoot[appKey];

  const isGroup = Boolean(payload.isGroup && (payload.groupName || payload.compartmentTitle));
  const compTitle = isGroup
    ? String(payload.groupName || payload.compartmentTitle || 'Group Chat').trim()
    : String(payload.compartmentTitle || payload.sender || payload.senderEmail || 'Contact').trim();
  const itemSender = String(payload.sender || compTitle).trim();
  const ts = Number(payload.sourceTimestamp) || Number(payload.timestamp) || Date.now();
  const dateTime = payload.dateTime || formatFullNotiDateTime(ts);
  const timeShort = payload.time || formatShortCallTimestamp(ts);
  const body = String(payload.body || payload.summary || '').trim();
  const fpInfo = computeNotiFingerprint(appKey, compTitle, body, ts);
  const fp = payload.fingerprint || fpInfo.fp;
  const itemId = payload.id || `n_${ts}`;
  const incomingAvatar = normalizeAvatarDataUri(payload.avatarUri || payload.avatarBase64 || '');

  const prevGroup = bucket[compTitle] || {
    compartmentTitle: compTitle,
    isGroup,
    groupName: isGroup ? compTitle : '',
    senderEmail: payload.senderEmail || '',
    avatarUri: incomingAvatar,
    items: [],
  };
  const prevItems = Array.isArray(prevGroup.items) ? [...prevGroup.items] : [];
  const dupIdx = prevItems.findIndex((it) => {
    if (itemId && it.id === itemId) return true;
    if (fp && it.fingerprint && it.fingerprint === fp) return true;
    const prevTs = Number(it.sourceTimestamp) || Number(it.timestamp) || 0;
    const prevBase =
      it.baseKey ||
      computeNotiFingerprint(appKey, compTitle, it.summary || it.body || '', prevTs).baseKey;
    if (prevBase === fpInfo.baseKey && (ts <= prevTs || Math.abs(prevTs - ts) <= 15000)) {
      return true;
    }
    return (
      Math.abs(prevTs - ts) <= 15000 &&
      normalizeNotiSegment(it.summary || it.body || '') === fpInfo.normText &&
      normalizeNotiSegment(it.sender || '') === normalizeNotiSegment(itemSender)
    );
  });
  if (dupIdx === -1) {
    prevItems.unshift({
      id: itemId,
      sender: itemSender,
      senderEmail: payload.senderEmail || prevGroup.senderEmail || '',
      to: payload.to || '',
      subject: payload.subject || '',
      summary: body,
      body,
      fullBody: String(payload.fullBody || '').trim() || body,
      imapSynced: Boolean(payload.imapSynced),
      otp: payload.otp || '',
      time: timeShort,
      dateTime,
      timestamp: ts,
      sourceTimestamp: ts,
      fingerprint: fp,
      baseKey: fpInfo.baseKey,
      offlineSynced: Boolean(payload.offlineSynced),
      deletedOnPhone: false,
    });
    prevItems.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
  } else if (payload.fullBody || payload.imapSynced) {
    prevItems[dupIdx] = {
      ...prevItems[dupIdx],
      subject: payload.subject || prevItems[dupIdx].subject,
      senderEmail: payload.senderEmail || prevItems[dupIdx].senderEmail || '',
      to: payload.to || prevItems[dupIdx].to || '',
      fullBody: String(payload.fullBody || prevItems[dupIdx].fullBody || prevItems[dupIdx].body || '').trim(),
      imapSynced: Boolean(payload.imapSynced || prevItems[dupIdx].imapSynced),
    };
  }

  bucket[compTitle] = {
    ...prevGroup,
    isGroup: prevGroup.isGroup || isGroup,
    groupName: prevGroup.groupName || (isGroup ? compTitle : ''),
    senderEmail: prevGroup.senderEmail || payload.senderEmail || '',
    avatarUri: incomingAvatar || prevGroup.avatarUri || '',
    items: prevItems.slice(0, 80),
  };
  return nextRoot;
}
