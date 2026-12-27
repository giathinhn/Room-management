// Load env config first (validates required vars)
const http = require('http');
const env = require('./config/env');
const app = require('./app');
const prisma = require('./config/database');
const { initSocket } = require('./config/socket');

const PORT = env.PORT;
const SHUTDOWN_TIMEOUT_MS = 5000;
const httpServer = http.createServer(app);
const io = initSocket(httpServer);
let isShuttingDown = false;

/**
 * Graceful shutdown handler
 */
async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
  if (httpServer.listening) {
    const closePromise = new Promise((resolve) => io.close(() => resolve()));
    httpServer.closeIdleConnections?.();

    let timeoutId;
    const timeoutPromise = new Promise((resolve) => {
      timeoutId = setTimeout(() => {
        httpServer.closeAllConnections?.();
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);
      timeoutId.unref?.();
    });

    await Promise.race([closePromise, timeoutPromise]);
    clearTimeout(timeoutId);
  }
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

/**
 * Handle unhandled promise rejections
 */
process.on('unhandledRejection', (reason, promise) => {
  console.error('[Server] Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

/**
 * Start server
 */
async function start() {
  try {
    // Test database connection
    await prisma.$connect();
    console.log('[Database] Connected successfully.');

    httpServer.listen(PORT, () => {
      console.log(`[Server] Running on http://localhost:${PORT}`);
      console.log(`[Server] Environment: ${env.NODE_ENV}`);
      console.log(`[Server] Health check: http://localhost:${PORT}/api/health`);
    });

    // Start email reminder cron job only when SMTP is configured
    if (env.SMTP_HOST) {
      const { startReminderJob } = require('./jobs/reminder.job');
      startReminderJob();
      console.log('[Server] 📧 Reminder cron job started.');
    } else {
      console.log('[Server] ⚠️  SMTP not configured — reminder cron job skipped.');
    }

    // Start check-in / auto-release cron job
    const { startCheckInJob } = require('./jobs/checkin.job');
    startCheckInJob();
    console.log('[Server] ⏰ Check-in / Auto-release cron job started.');
  } catch (error) {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  }
}

start(); // Restart trigger
