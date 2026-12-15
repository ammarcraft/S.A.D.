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

/**
 * Extracts 4-to-8 digit OTP codes cleanly (prioritizing OTP/verification contexts,
 * falling back to standalone 4-8 digit security codes in SMS/Messages).
 */
export function extractOtpCode(text, strictKeyword = false) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  const hasKeyword =
    /(?:\botp\b|verif|code|\bpin\b|passcode|one[- ]?time|login|security|auth|2fa|confirm)/i.test(low);

  // Skip phone numbers or currency sums before extracting OTP
  const stripped = clean
    .replace(/\+\d[\d\s-]{7,15}\d/g, ' ')
    .replace(/(?:rs\.?|inr|\$|usd|eur)\s*\d[\d,.]*/gi, ' ');

  if (hasKeyword) {
    const m = stripped.match(/(?:^|[^0-9])(\d{4,8})(?:[^0-9]|$)/);
    if (m && m[1]) return m[1];
  }
  if (!strictKeyword) {
    const isolated = stripped.match(/\b(\d{4,8})\b/);
    if (isolated && isolated[1] && !/^(?:19|20)\d{2}$/.test(isolated[1])) {
      return isolated[1];
    }
  }
  return '';
}

/**
 * Gmail Notification Parser:
 * - Explicitly ignores user's own account email (ammarkhan6211@gmail.com) and android.subText.
 * - Extracts actual sender Name + Email from title, bigText, textLines, and body.
 */
export function parseGmailNotification(raw = {}) {
  const title = String(raw.title || '').trim();
  const body = String(raw.body || '').trim();
  const bigText = String(raw.bigText || '').trim();
  const senderField = String(raw.sender || '').trim();
  const lines = normalizeLines(raw.textLines);

  // Intentionally EXCLUDE raw.emailOrSubText / android.subText (holds recipient account)
  const searchPool = [senderField, title, bigText, ...lines, body].filter(Boolean);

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

  let subject = String(raw.subject || '').trim();
  let preview = bigText || body;

  if (!subject) {
    if (lines.length >= 1) {
      const firstLine = lines[0].replace(EMAIL_GLOBAL_RE, '').replace(/[<>]/g, '').trim();
      if (firstLine && firstLine.toLowerCase() !== senderName.toLowerCase()) {
        subject = firstLine;
      }
    }
    if (!subject && bigText) {
      const bLines = bigText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (bLines.length >= 2) {
        subject = bLines[0];
        preview = bLines.slice(1).join(' ');
      } else if (bLines.length === 1 && title && title.toLowerCase() !== senderName.toLowerCase()) {
        subject = title;
      }
    }
    if (!subject && title && title.toLowerCase() !== senderName.toLowerCase()) {
      subject = title;
    }
    if (!subject) {
      subject = 'New Email';
    }
  }

  if (!preview || preview.toLowerCase() === USER_OWN_EMAIL) {
    preview = lines.slice(1).join(' ') || body || subject;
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
    body: preview,
    otp,
  };
}

/**
 * Parses Google Messages (MessagingStyle) & WhatsApp payloads:
 * - Filters out generic summary notifications ("2 new messages") unless concrete entries exist
 * - Extracts MessagingStyle messages / textLines / bigText cleanly + detects 4-8 digit OTPs
 */
export function parseMessagingNotification(raw = {}, appKey = 'messages') {
  const title = String(raw.title || '').trim();
  const body = String(raw.body || '').trim();
  const bigText = String(raw.bigText || '').trim();
  const convTitle = String(raw.conversationTitle || '').trim();
  const lines = normalizeLines(raw.textLines);

  let styleMessages = Array.isArray(raw.messages) ? raw.messages : [];
  if (styleMessages.length === 0 && typeof raw.messagingStyleJson === 'string' && raw.messagingStyleJson.trim()) {
    try {
      const parsed = JSON.parse(raw.messagingStyleJson);
      if (Array.isArray(parsed)) styleMessages = parsed;
    } catch (_e) {}
  }

  let actualSender = '';
  let actualText = '';

  if (styleMessages.length > 0) {
    const latest = styleMessages[styleMessages.length - 1] || {};
    actualSender = String(latest.sender || convTitle || title || raw.sender || '').trim();
    actualText = styleMessages
      .slice(-2)
      .map((m) => String(m?.text || '').trim())
      .filter(Boolean)
      .join(' | ');
  }

  if (!actualText) {
    const candidateLines = lines.filter((l) => !GENERIC_MSG_SUMMARY_RE.test(l));
    if (candidateLines.length > 0) {
      const latestLine = candidateLines[candidateLines.length - 1];
      const colonIdx = latestLine.indexOf(':');
      if (colonIdx > 0 && colonIdx < 36) {
        actualSender = actualSender || latestLine.slice(0, colonIdx).trim();
        actualText = latestLine.slice(colonIdx + 1).trim();
      } else {
        actualText = latestLine;
      }
    }
  }

  if (!actualText) {
    actualText = bigText || body;
  }
  if (!actualSender) {
    actualSender = convTitle || String(raw.sender || title || raw.emailOrSubText || 'Contact').trim();
  }

  // Filter out generic summary alerts ("2 new messages", etc.) when no concrete message exists
  const isSummaryOnly =
    (Boolean(raw.isGroupSummary) && styleMessages.length === 0 && lines.filter((l) => !GENERIC_MSG_SUMMARY_RE.test(l)).length === 0) ||
    GENERIC_MSG_SUMMARY_RE.test(actualText) ||
    GENERIC_MSG_SUMMARY_RE.test(body) && !bigText && styleMessages.length === 0;

  if (isSummaryOnly || !actualText) {
    return null;
  }

  const otp = extractOtpCode(`${title} ${actualText}`, appKey !== 'messages');

  return {
    sender: actualSender,
    senderEmail: '',
    subject: convTitle && convTitle !== actualSender ? convTitle : '',
    body: actualText,
    otp,
  };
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
  const lastTurn = cleanTurns[cleanTurns.length - 1]?.text || '';
  const tldr = firstCaller
    ? `${callerName} (${duration}): ${firstCaller}${meLines.length > 0 ? ` — Agreed/Replied: ${meLines[meLines.length - 1]}` : ''}`
    : `Call with ${callerName} (${duration}): ${lastTurn}`;

  const highlights = actionItems.length > 0
    ? actionItems
    : cleanTurns.slice(0, 3).map((t) => {
        const isMe = t.sender === 'ME' || String(t.speaker || '').toUpperCase() === 'YOU';
        return `${isMe ? 'You' : callerName}: ${t.text}`;
      });

  return {
    tldr: tldr.length > 160 ? `${tldr.slice(0, 157)}...` : tldr,
    highlights,
  };
}
