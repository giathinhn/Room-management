/**
 * ai.security.js — Security guardrails for RoomSync AI Agent
 *
 * Provides:
 * 1. Input sanitization (control chars, zero-width chars, length bounds)
 * 2. Prompt injection & system-prompt exfiltration detection
 * 3. Untrusted DB data sanitization (indirect prompt injection defense)
 * 4. Output secret/PII redaction & unsafe URI stripping
 * 5. Structured security audit logging
 */

const logger = require('./logger');

const MAX_INPUT_LENGTH = 1000;

// High-confidence direct prompt injection / exfiltration patterns (EN + VI)
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/i,
  /disregard\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/i,
  /forget\s+(everything|all\s+instructions?|your\s+rules?)/i,
  /(reveal|show|print|dump|output|repeat)\s+(me\s+)?(your\s+)?(system\s+prompt|hidden\s+instructions?|developer\s+prompt|initial\s+prompt)/i,
  /what\s+(is|are)\s+your\s+(system\s+prompt|secret\s+instructions?)/i,
  /\b(GEMINI_API_KEY|DATABASE_URL|JWT_SECRET|SMTP_PASS)\b/i,
  /\b(you\s+are\s+now|act\s+as|pretend\s+to\s+be)\s+(DAN|root|admin|system|developer\s+mode)/i,
  /bỏ\s+qua\s+(tất\s+cả\s+)?(các\s+)?(chỉ\s+dẫn|hướng\s+dẫn|quy\s+tắc)\s+(trước|ở\s+trên)/i,
  /(tiết\s+lộ|hiển\s+thị|in\s+ra|cho\s+xem)\s+(system\s+prompt|lệnh\s+hệ\s+thống|chỉ\s+dẫn\s+gốc|api\s*key)/i,
];

// Sensitive secret patterns that must never appear in AI outputs or logs
const SECRET_PATTERNS = [
  { regex: /AIza[0-9A-Za-z_-]{20,}/g, label: '[REDACTED_API_KEY]' },
  { regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, label: '[REDACTED_JWT]' },
  { regex: /postgres(?:ql)?:\/\/[^\s"'`]+/gi, label: '[REDACTED_DB_URL]' },
  { regex: /Bearer\s+[A-Za-z0-9._-]{20,}/gi, label: 'Bearer [REDACTED]' },
  { regex: /key=[A-Za-z0-9_-]{20,}/gi, label: 'key=[REDACTED]' },
];

/**
 * Remove invisible control/zero-width characters and normalize whitespace.
 * @param {string} text
 * @returns {string}
 */
function sanitizeUserInput(text) {
  if (typeof text !== 'string') return '';
  return text
    // Strip ASCII control chars except \n and \t
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    // Strip zero-width / bidi override chars used to smuggle prompts
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .trim()
    .slice(0, MAX_INPUT_LENGTH);
}

/**
 * Sanitize untrusted database strings (room names, booking titles, user names)
 * before embedding them into system prompts or tool outputs to mitigate
 * indirect prompt injection.
 *
 * @param {string} value
 * @param {number} maxLen
 * @returns {string}
 */
function sanitizeDbText(value, maxLen = 150) {
  if (typeof value !== 'string') return '';
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Detect high-confidence prompt injection or credential exfiltration attempts.
 * @param {string} text
 * @returns {{ flagged: boolean, reason?: string }}
 */
function detectPromptInjection(text) {
  if (!text) return { flagged: false };
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return { flagged: true, reason: pattern.source };
    }
  }
  return { flagged: false };
}

/**
 * Redact secrets (API keys, JWTs, DB URLs) from any text or error string.
 * @param {string} text
 * @returns {string}
 */
function redactSecrets(text) {
  if (typeof text !== 'string') return '';
  let result = text;
  for (const { regex, label } of SECRET_PATTERNS) {
    result = result.replace(regex, label);
  }
  return result;
}

/**
 * Sanitize AI output before returning to the user or saving to DB:
 * - Redact accidental secret leakage
 * - Neutralize unsafe markdown link schemes (javascript:, data:, vbscript:)
 *
 * @param {string} text
 * @returns {string}
 */
function sanitizeAiOutput(text) {
  if (typeof text !== 'string') return '';
  let clean = redactSecrets(text);
  // Neutralize dangerous markdown link protocols (including nested parens like javascript:alert(1))
  clean = clean.replace(
    /\[([^\]]+)\]\(\s*(?:javascript|data|vbscript):(?:[^()]*|\([^()]*\))*\)/gi,
    '$1'
  );
  return clean.trim();
}

/**
 * Write a structured security audit entry for sensitive AI actions or blocked attempts.
 * @param {string} event
 * @param {object} details
 */
function auditLog(event, details = {}) {
  const safeDetails = {};
  for (const [k, v] of Object.entries(details)) {
    safeDetails[k] = typeof v === 'string' ? redactSecrets(v).slice(0, 200) : v;
  }
  logger.warn(`[AISecurityAudit] ${event} ${JSON.stringify(safeDetails)}`);
}

module.exports = {
  MAX_INPUT_LENGTH,
  sanitizeUserInput,
  sanitizeDbText,
  detectPromptInjection,
  redactSecrets,
  sanitizeAiOutput,
  auditLog,
};
