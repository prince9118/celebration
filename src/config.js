import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

export function loadConfig(overrides = {}) {
  loadDotEnv(path.join(PROJECT_ROOT, '.env'));

  const env = { ...process.env, ...overrides };
  const mailMode = String(env.MAIL_MODE || 'dry-run').toLowerCase();
  if (!['dry-run', 'smtp', 'resend'].includes(mailMode)) {
    throw new Error(`Invalid MAIL_MODE "${mailMode}". Use "dry-run", "smtp", or "resend".`);
  }

  const sendTime = String(env.SEND_TIME || '09:00');
  if (!/^\d{2}:\d{2}$/.test(sendTime)) {
    throw new Error(`Invalid SEND_TIME "${sendTime}". Expected HH:MM (24-hour format).`);
  }

  const dataDir = path.resolve(env.DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  const outboxDir = path.resolve(env.OUTBOX_DIR || path.join(PROJECT_ROOT, 'outbox'));

  return {
    port: parsePositiveInt(env.PORT, 3000),
    baseUrl: String(env.BASE_URL || `http://localhost:${parsePositiveInt(env.PORT, 3000)}`).replace(/\/+$/, ''),
    adminToken: String(env.ADMIN_TOKEN || 'change-this-admin-token'),
    sendMonth: parsePositiveInt(env.SEND_MONTH, 12),
    sendDay: parsePositiveInt(env.SEND_DAY, 25),
    sendTime,
    timezone: String(env.TIMEZONE || 'Asia/Kolkata'),
    schedulerPollSeconds: parsePositiveInt(env.SCHEDULER_POLL_SECONDS, 30),
    mailMode,
    fromName: String(env.FROM_NAME || 'Holiday Greetings'),
    fromEmail: String(env.FROM_EMAIL || 'hello@example.com'),
    replyTo: String(env.REPLY_TO || env.FROM_EMAIL || 'hello@example.com'),
    mailingAddress: String(env.MAILING_ADDRESS || 'Update MAILING_ADDRESS in .env'),
    emailSubject: String(env.EMAIL_SUBJECT || "Season's Greetings — Happy December 25!"),
    batchSize: parsePositiveInt(env.BATCH_SIZE, 25),
    rateLimitPerSec: parsePositiveInt(env.RATE_LIMIT_PER_SEC, 5),
    maxRetries: parsePositiveInt(env.MAX_RETRIES, 3),
    retryBaseDelayMs: parsePositiveInt(env.RETRY_BASE_DELAY_MS, 500),
    smtp: {
      host: String(env.SMTP_HOST || ''),
      port: parsePositiveInt(env.SMTP_PORT, 587),
      secure: parseBoolean(env.SMTP_SECURE, false),
      user: String(env.SMTP_USER || ''),
      pass: String(env.SMTP_PASS || ''),
    },
    resendApiKey: String(env.RESEND_API_KEY || ''),
    dataDir,
    outboxDir,
    subscribersFile: path.join(dataDir, 'subscribers.json'),
    deliveryLogFile: path.join(dataDir, 'delivery-log.json'),
    templateFile: path.join(dataDir, 'template.json'),
  };
}
