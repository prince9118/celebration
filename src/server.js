import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CampaignRunner } from './campaign.js';
import { loadConfig, PROJECT_ROOT } from './config.js';
import { checkEmail, processEmail } from './emailProcessor.js';
import { createMailer } from './mailer.js';
import { createScheduler, getZonedDateParts } from './scheduler.js';
import { isValidEmail, Store } from './store.js';
import {
  getDefaultTemplate,
  renderConfirmationEmail,
  renderDec25Email,
  resolveTemplate,
  TEMPLATE_PLACEHOLDERS,
} from './template.js';

const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(payload);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseJsonBody(raw) {
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function isAuthorized(req, expectedToken) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice('Bearer '.length).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function createRateLimiter(maxRequests = 20, windowMs = 60_000) {
  const hits = new Map();
  return function check(ip) {
    const now = Date.now();
    const record = hits.get(ip);
    if (!record || now - record.start >= windowMs) {
      hits.set(ip, { count: 1, start: now });
      return true;
    }
    record.count += 1;
    return record.count <= maxRequests;
  };
}

function renderStatusPage({ title, message }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;padding:24px}
    .card{max-width:460px;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:32px;box-shadow:0 4px 24px rgba(0,0,0,.05);text-align:center}
    h1{margin:0 0 12px;font-size:22px;color:#0f3d2e}
    p{margin:0 0 20px;line-height:1.6;color:#4b5563}
    a{color:#0f3d2e;font-weight:600;text-decoration:none}
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/">Back to home</a>
  </main>
</body>
</html>`;
}

function serveStaticFile(res, relativePath) {
  const safePath = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
    return false;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return false;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
  return true;
}

function parseCsvLine(line) {
  const values = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  values.push(current.trim());
  return values;
}

function listOutboxFiles(outboxDir) {
  if (!fs.existsSync(outboxDir)) return [];
  const entries = [];
  for (const folder of fs.readdirSync(outboxDir)) {
    const folderPath = path.join(outboxDir, folder);
    if (!fs.statSync(folderPath).isDirectory()) continue;
    for (const file of fs.readdirSync(folderPath)) {
      if (!file.endsWith('.eml')) continue;
      const fullPath = path.join(folderPath, file);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      entries.push({
        folder,
        file,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
  }
  return entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function isSafeSegment(segment) {
  return typeof segment === 'string' && segment.length > 0 && /^[a-zA-Z0-9._-]+$/.test(segment) && !segment.includes('..');
}

export function createApp({ config = loadConfig(), logger = console } = {}) {
  const store = new Store(config.subscribersFile, config.deliveryLogFile, config.templateFile);
  const mailer = createMailer(config);
  const campaignRunner = new CampaignRunner({ config, store, mailer, logger });
  const scheduler = createScheduler({ config, campaignRunner, store, logger });
  const allowSubscribe = createRateLimiter(20, 60_000);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', config.baseUrl);
      const { pathname, searchParams } = url;

      if (req.method === 'GET' && pathname === '/') {
        if (serveStaticFile(res, 'index.html')) return;
        return sendJson(res, 404, { error: 'Frontend index.html not found' });
      }

      if (req.method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
        if (serveStaticFile(res, 'admin.html')) return;
        return sendJson(res, 404, { error: 'Frontend admin.html not found' });
      }

      if (req.method === 'GET' && ['/styles.css', '/app.js', '/admin.js', '/snow.js'].includes(pathname)) {
        if (serveStaticFile(res, pathname.slice(1))) return;
      }

      if (req.method === 'GET' && pathname === '/api/public/info') {
        const local = getZonedDateParts(new Date(), config.timezone);
        const stats = store.getStats();
        const activeTemplate = resolveTemplate(config, store.getTemplate());
        return sendJson(res, 200, {
          fromName: config.fromName,
          emailSubject: activeTemplate.subject,
          memo: {
            headline: activeTemplate.headline,
            subtitle: activeTemplate.subtitle,
            body: activeTemplate.body,
            signOff: activeTemplate.signOff,
          },
          mailMode: config.mailMode,
          subscribedCount: stats.subscribed,
          schedule: {
            month: config.sendMonth,
            day: config.sendDay,
            time: config.sendTime,
            timezone: config.timezone,
          },
          currentLocal: local,
        });
      }

      if (req.method === 'GET' && pathname === '/ready') {
        return sendJson(res, 200, { ready: true });
      }

      if (req.method === 'GET' && pathname === '/health') {
        const local = getZonedDateParts(new Date(), config.timezone);
        return sendJson(res, 200, {
          ok: true,
          mailMode: config.mailMode,
          timezone: config.timezone,
          currentLocalTime: `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')} ${local.time}`,
          scheduledFor: `${String(config.sendMonth).padStart(2, '0')}-${String(config.sendDay).padStart(2, '0')} ${config.sendTime}`,
        });
      }

      if (req.method === 'POST' && pathname === '/api/email/check') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (!allowSubscribe(ip)) {
          return sendJson(res, 429, { error: 'Too many requests. Please try again in a minute.' });
        }
        const raw = await readBody(req);
        let body;
        try {
          body = parseJsonBody(raw);
        } catch {
          return sendJson(res, 400, { error: 'Invalid JSON body.' });
        }
        const checkMx = body.checkMx !== undefined ? Boolean(body.checkMx) : true;
        const result = await checkEmail(body.email, { checkMx });
        return sendJson(res, result.valid ? 200 : 422, result);
      }

      if (req.method === 'POST' && pathname === '/api/subscribe') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (!allowSubscribe(ip)) {
          return sendJson(res, 429, { error: 'Too many requests. Please try again in a minute.' });
        }

        const raw = await readBody(req);
        let body;
        try {
          body = parseJsonBody(raw);
        } catch {
          return sendJson(res, 400, { error: 'Invalid JSON body.' });
        }

        if (!body.consent) {
          return sendJson(res, 400, { error: 'Explicit opt-in consent is required.' });
        }

        if (!isValidEmail(body.email)) {
          return sendJson(res, 400, { error: 'Please provide a valid email address.' });
        }

        const { subscriber, alreadySubscribed } = store.addOrUpdateSubscriber({
          email: body.email,
          name: body.name || '',
          consentSource: 'web-signup',
          preConfirmed: false,
        });

        if (alreadySubscribed) {
          return sendJson(res, 200, {
            ok: true,
            status: 'subscribed',
            message: 'This email is already confirmed on the December 25 list.',
          });
        }

        const confirmation = renderConfirmationEmail({ subscriber, config });
        await mailer.sendEmail(
          {
            to: subscriber.email,
            subject: confirmation.subject,
            text: confirmation.text,
            html: confirmation.html,
            unsubscribeUrl: confirmation.unsubscribeUrl,
          },
          { folder: 'confirmations' }
        );

        return sendJson(res, 202, {
          ok: true,
          status: 'pending',
          message:
            config.mailMode === 'dry-run'
              ? 'Subscription saved (dry-run mode: confirmation email written to outbox/confirmations/).'
              : 'Please check your inbox to confirm your subscription.',
        });
      }

      if (req.method === 'GET' && pathname === '/confirm') {
        const token = searchParams.get('token') || '';
        const updated = store.confirmByToken(token);
        if (!updated) {
          return sendHtml(
            res,
            404,
            renderStatusPage({
              title: 'Invalid or expired link',
              message: 'That confirmation link is invalid or has already been used.',
            })
          );
        }
        return sendHtml(
          res,
          200,
          renderStatusPage({
            title: 'Subscription confirmed!',
            message: `${updated.email} is now subscribed to the annual December 25 email.`,
          })
        );
      }

      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/unsubscribe') {
        const token = searchParams.get('token') || '';
        const updated = store.unsubscribeByToken(token);
        if (req.method === 'POST') {
          if (!updated) return sendJson(res, 404, { error: 'Invalid unsubscribe token.' });
          return sendJson(res, 200, { ok: true, status: 'unsubscribed', email: updated.email });
        }
        if (!updated) {
          return sendHtml(
            res,
            404,
            renderStatusPage({
              title: 'Invalid unsubscribe link',
              message: 'We could not find an active subscription matching that link.',
            })
          );
        }
        return sendHtml(
          res,
          200,
          renderStatusPage({
            title: 'You are unsubscribed',
            message: `${updated.email} has been removed from future December 25 emails.`,
          })
        );
      }

      if (pathname.startsWith('/api/admin/')) {
        if (!isAuthorized(req, config.adminToken)) {
          return sendJson(res, 401, { error: 'Unauthorized. Provide Authorization: Bearer <ADMIN_TOKEN>.' });
        }

        if (req.method === 'GET' && pathname === '/api/admin/readiness') {
          const checks = [
            {
              id: 'admin-token',
              label: 'Strong ADMIN_TOKEN configured',
              ok: config.adminToken !== 'change-this-admin-token' && config.adminToken.length >= 16,
            },
            {
              id: 'base-url',
              label: 'Public HTTPS BASE_URL configured',
              ok: config.baseUrl.startsWith('https://'),
            },
            {
              id: 'mailing-address',
              label: 'Physical MAILING_ADDRESS set (CAN-SPAM)',
              ok: !config.mailingAddress.includes('Update MAILING_ADDRESS'),
            },
            {
              id: 'mail-mode',
              label: 'Live mail provider configured (smtp or resend)',
              ok: config.mailMode === 'smtp'
                ? Boolean(config.smtp.host && config.smtp.user && config.smtp.pass)
                : config.mailMode === 'resend'
                  ? Boolean(config.resendApiKey)
                  : false,
            },
          ];
          return sendJson(res, 200, {
            ready: checks.every((c) => c.ok),
            mailMode: config.mailMode,
            checks,
          });
        }

        if (req.method === 'GET' && pathname === '/api/admin/status') {
          const year = Number(searchParams.get('year') || getZonedDateParts(new Date(), config.timezone).year);
          const deliveryMap = store.getYearDeliveryMap(year);
          const deliveries = Object.values(deliveryMap);
          return sendJson(res, 200, {
            mailMode: config.mailMode,
            schedule: {
              month: config.sendMonth,
              day: config.sendDay,
              time: config.sendTime,
              timezone: config.timezone,
            },
            subscribers: store.getStats(),
            campaign: {
              year,
              sent: deliveries.filter((d) => d.status === 'sent').length,
              failed: deliveries.filter((d) => d.status === 'failed').length,
              isRunning: campaignRunner.isRunning,
            },
          });
        }

        if (req.method === 'GET' && pathname === '/api/admin/subscribers') {
          const list = store.listSubscribers().map(({ confirmToken, unsubscribeToken, ...safe }) => safe);
          return sendJson(res, 200, { count: list.length, subscribers: list });
        }

        if (req.method === 'GET' && pathname === '/api/admin/subscribers/export') {
          const list = store.listSubscribers();
          const escapeCsv = (val) => {
            const s = String(val ?? '');
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          };
          const rows = [
            'email,name,status,consentSource,consentedAt,createdAt',
            ...list.map((s) =>
              [s.email, s.name, s.status, s.consentSource, s.consentedAt || '', s.createdAt].map(escapeCsv).join(',')
            ),
          ];
          const csv = rows.join('\n') + '\n';
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="subscribers.csv"',
            'Content-Length': Buffer.byteLength(csv),
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(csv);
          return;
        }

        const unsubMatch = pathname.match(/^\/api\/admin\/subscribers\/([^/]+)\/unsubscribe$/);
        if (req.method === 'POST' && unsubMatch) {
          const id = decodeURIComponent(unsubMatch[1]);
          const updated = store.unsubscribeById(id);
          if (!updated) return sendJson(res, 404, { error: 'Subscriber not found.' });
          return sendJson(res, 200, { ok: true, id: updated.id, status: updated.status });
        }

        const deleteMatch = pathname.match(/^\/api\/admin\/subscribers\/([^/]+)$/);
        if (req.method === 'DELETE' && deleteMatch) {
          const id = decodeURIComponent(deleteMatch[1]);
          const deleted = store.deleteById(id);
          if (!deleted) return sendJson(res, 404, { error: 'Subscriber not found.' });
          return sendJson(res, 200, { ok: true, id });
        }

        if (req.method === 'POST' && pathname === '/api/admin/subscribers/import') {
          const raw = await readBody(req, 512 * 1024);
          let body = {};
          try {
            body = parseJsonBody(raw);
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }

          const consentSource = String(body.consentSource || 'admin-import').trim().slice(0, 100);
          let items = [];

          if (Array.isArray(body.subscribers)) {
            items = body.subscribers;
          } else if (typeof body.csv === 'string' && body.csv.trim()) {
            const lines = body.csv
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);
            if (lines.length > 0) {
              const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
              const hasHeader = header.includes('email');
              const emailIdx = hasHeader ? header.indexOf('email') : 0;
              const nameIdx = hasHeader ? header.indexOf('name') : 1;
              const startIdx = hasHeader ? 1 : 0;
              for (let i = startIdx; i < lines.length; i += 1) {
                const cols = parseCsvLine(lines[i]);
                items.push({ email: cols[emailIdx] || '', name: nameIdx >= 0 ? cols[nameIdx] || '' : '' });
              }
            }
          } else {
            return sendJson(res, 400, { error: 'Provide either "csv" string or "subscribers" array.' });
          }

          let added = 0;
          let skipped = 0;
          let invalid = 0;

          for (const item of items) {
            if (!isValidEmail(item?.email)) {
              invalid += 1;
              continue;
            }
            const resItem = store.addOrUpdateSubscriber({
              email: item.email,
              name: item.name || '',
              consentSource,
              preConfirmed: true,
            });
            if (resItem.alreadySubscribed) skipped += 1;
            else added += 1;
          }

          return sendJson(res, 200, { ok: true, added, skipped, invalid, consentSource });
        }

        if (req.method === 'GET' && pathname === '/api/admin/template') {
          const custom = store.getTemplate();
          const defaults = getDefaultTemplate(config);
          return sendJson(res, 200, {
            isCustom: Boolean(custom),
            template: resolveTemplate(config, custom),
            defaults,
            placeholders: TEMPLATE_PLACEHOLDERS,
          });
        }

        if (req.method === 'PUT' && pathname === '/api/admin/template') {
          const raw = await readBody(req, 64 * 1024);
          let body = {};
          try {
            body = parseJsonBody(raw);
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }

          const required = ['subject', 'headline', 'greeting', 'body'];
          for (const key of required) {
            if (!String(body[key] ?? '').trim()) {
              return sendJson(res, 400, { error: `Field "${key}" cannot be empty.` });
            }
          }

          const saved = store.saveTemplate(body);
          return sendJson(res, 200, {
            ok: true,
            isCustom: true,
            template: resolveTemplate(config, saved),
          });
        }

        if (req.method === 'DELETE' && pathname === '/api/admin/template') {
          store.resetTemplate();
          return sendJson(res, 200, {
            ok: true,
            isCustom: false,
            template: getDefaultTemplate(config),
          });
        }

        if (req.method === 'GET' && pathname === '/api/admin/preview') {
          const year = Number(searchParams.get('year') || getZonedDateParts(new Date(), config.timezone).year);
          const name = String(searchParams.get('name') || 'Sample Subscriber').slice(0, 120);
          const rendered = renderDec25Email({
            subscriber: {
              email: 'preview@example.com',
              name,
              unsubscribeToken: 'sample-unsubscribe-token',
            },
            config,
            year,
            template: store.getTemplate(),
          });
          return sendJson(res, 200, { year, ...rendered });
        }

        if (req.method === 'POST' && pathname === '/api/admin/preview') {
          const raw = await readBody(req, 64 * 1024);
          let body = {};
          try {
            body = parseJsonBody(raw);
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }
          const year = Number(body.year || getZonedDateParts(new Date(), config.timezone).year);
          const name = String(body.name || 'Sample Subscriber').slice(0, 120);
          const draft = body.template && typeof body.template === 'object' ? body.template : store.getTemplate();
          const rendered = renderDec25Email({
            subscriber: {
              email: 'preview@example.com',
              name,
              unsubscribeToken: 'sample-unsubscribe-token',
            },
            config,
            year,
            template: draft,
          });
          return sendJson(res, 200, { year, ...rendered });
        }

        if (req.method === 'GET' && pathname === '/api/admin/outbox') {
          return sendJson(res, 200, { files: listOutboxFiles(config.outboxDir) });
        }

        if (req.method === 'GET' && pathname === '/api/admin/deliveries') {
          const year = Number(searchParams.get('year') || getZonedDateParts(new Date(), config.timezone).year);
          const deliveryMap = store.getYearDeliveryMap(year);
          const deliveries = Object.entries(deliveryMap)
            .map(([email, entry]) => ({ email, ...entry }))
            .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
          return sendJson(res, 200, { year, count: deliveries.length, deliveries });
        }

        if (req.method === 'GET' && pathname === '/api/admin/outbox/file') {
          const folder = searchParams.get('folder') || '';
          const file = searchParams.get('file') || '';
          if (!isSafeSegment(folder) || !isSafeSegment(file) || !file.endsWith('.eml')) {
            return sendJson(res, 400, { error: 'Invalid folder or filename.' });
          }
          const fullPath = path.resolve(config.outboxDir, folder, file);
          if (!fullPath.startsWith(config.outboxDir + path.sep) || !fs.existsSync(fullPath)) {
            return sendJson(res, 404, { error: 'Outbox file not found.' });
          }
          return sendJson(res, 200, {
            folder,
            file,
            content: fs.readFileSync(fullPath, 'utf8'),
          });
        }

        if (req.method === 'POST' && pathname === '/api/admin/email/process') {
          const raw = await readBody(req, 256 * 1024);
          let body = {};
          try {
            body = parseJsonBody(raw);
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }

          const action = String(body.action || 'verify');
          if (!['verify', 'subscribe', 'send-test'].includes(action)) {
            return sendJson(res, 400, { error: 'Invalid action. Use "verify", "subscribe", or "send-test".' });
          }

          const checkMx = body.checkMx !== undefined ? Boolean(body.checkMx) : true;
          const preConfirmed = Boolean(body.preConfirmed);
          const consentSource = String(body.consentSource || 'admin-email-processor').slice(0, 100);
          const year = body.year || getZonedDateParts(new Date(), config.timezone).year;
          const ctx = { config, store, mailer, checkMx };

          if (Array.isArray(body.emails)) {
            const results = [];
            for (const item of body.emails) {
              const entry = typeof item === 'string' ? { email: item } : item || {};
              results.push(
                await processEmail(
                  {
                    email: entry.email,
                    name: entry.name || '',
                    action,
                    preConfirmed,
                    consentSource,
                    year,
                  },
                  ctx
                )
              );
            }
            const validCount = results.filter((r) => r.ok).length;
            return sendJson(res, 200, {
              ok: true,
              action,
              total: results.length,
              valid: validCount,
              invalid: results.length - validCount,
              results,
            });
          }

          const result = await processEmail(
            {
              email: body.email,
              name: body.name || '',
              action,
              preConfirmed,
              consentSource,
              year,
            },
            ctx
          );
          return sendJson(res, result.ok ? 200 : 422, result);
        }

        if (req.method === 'POST' && pathname === '/api/admin/campaign/run') {
          const raw = await readBody(req);
          let body = {};
          try {
            body = parseJsonBody(raw);
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }
          const year = body.year || getZonedDateParts(new Date(), config.timezone).year;
          const dryRun = body.dryRun !== undefined ? Boolean(body.dryRun) : config.mailMode === 'dry-run';
          const limit = body.limit ? Number(body.limit) : Infinity;
          const result = await campaignRunner.run({ year, dryRun, limit });
          return sendJson(res, 200, result);
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      logger.error?.('[server] request error:', err);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  return { server, store, mailer, campaignRunner, scheduler, config };
}

function startMain() {
  const app = createApp();
  app.scheduler.start();
  app.server.listen(app.config.port, () => {
    console.log(`[server] Listening on ${app.config.baseUrl} (port ${app.config.port}, mode=${app.config.mailMode})`);
    if (app.config.adminToken === 'change-this-admin-token') {
      console.warn('[server] WARNING: Set a strong ADMIN_TOKEN in .env before exposing this server.');
    }
  });

  const shutdown = () => {
    app.scheduler.stop();
    app.server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMain();
}
