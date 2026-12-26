/**
 * aiRateLimit.middleware.js — Per-user rate limiter & concurrency guard for AI Agent
 *
 * Protects /api/ai/chat against:
 * - Rapid spam / Gemini quota exhaustion (15 req / minute, 100 req / hour per user)
 * - Parallel request flooding from the same user (max 1 active agent loop per user)
 *
 * Zero external dependencies; periodically prunes stale buckets.
 */

const ApiError = require('../utils/ApiError');
const { auditLog } = require('../utils/ai.security');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const MAX_PER_MINUTE = parseInt(process.env.AI_RATE_LIMIT_PER_MIN, 10) || 15;
const MAX_PER_HOUR = parseInt(process.env.AI_RATE_LIMIT_PER_HOUR, 10) || 100;

// Map<userId, number[]> storing request timestamps (ms)
const userBuckets = new Map();
// Set<userId> tracking currently in-flight AI chat requests
const activeRequests = new Set();

// Periodic cleanup every 10 minutes to prevent unbounded memory growth
const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - HOUR_MS;
  for (const [userId, timestamps] of userBuckets.entries()) {
    const recent = timestamps.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      userBuckets.delete(userId);
    } else {
      userBuckets.set(userId, recent);
    }
  }
}, 10 * MINUTE_MS);

// Do not keep Node process alive solely for cleanup timer
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

function aiRateLimit(req, res, next) {
  const userId = req.user?.id || req.ip;
  const now = Date.now();

  // 1. Concurrency guard: only 1 active agent loop per user at a time
  if (activeRequests.has(userId)) {
    auditLog('AI_CONCURRENT_REQUEST_BLOCKED', { userId });
    res.setHeader('Retry-After', '3');
    return next(
      new ApiError(
        429,
        'Trợ lý AI đang xử lý yêu cầu trước đó của bạn. Vui lòng đợi hoàn tất rồi thử lại.',
        'AI_REQUEST_IN_PROGRESS'
      )
    );
  }

  // 2. Sliding-window rate limits (per-minute and per-hour)
  const history = (userBuckets.get(userId) || []).filter((ts) => ts > now - HOUR_MS);
  const lastMinuteCount = history.filter((ts) => ts > now - MINUTE_MS).length;

  if (lastMinuteCount >= MAX_PER_MINUTE) {
    const oldestInMinute = history.find((ts) => ts > now - MINUTE_MS) || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldestInMinute + MINUTE_MS - now) / 1000));
    auditLog('AI_RATE_LIMIT_MINUTE', { userId, count: lastMinuteCount });
    res.setHeader('Retry-After', String(retryAfterSec));
    return next(
      new ApiError(
        429,
        `Bạn gửi tin nhắn quá nhanh. Vui lòng thử lại sau ${retryAfterSec} giây.`,
        'AI_RATE_LIMITED'
      )
    );
  }

  if (history.length >= MAX_PER_HOUR) {
    const oldestInHour = history[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldestInHour + HOUR_MS - now) / 1000));
    auditLog('AI_RATE_LIMIT_HOUR', { userId, count: history.length });
    res.setHeader('Retry-After', String(retryAfterSec));
    return next(
      new ApiError(
        429,
        'Bạn đã đạt giới hạn sử dụng AI trong giờ này. Vui lòng thử lại sau.',
        'AI_RATE_LIMITED'
      )
    );
  }

  history.push(now);
  userBuckets.set(userId, history);

  // Track active request and always release on finish/close
  activeRequests.add(userId);
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeRequests.delete(userId);
    }
  };
  res.on('finish', release);
  res.on('close', release);

  return next();
}

module.exports = aiRateLimit;
