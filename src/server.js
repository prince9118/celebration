import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { CampaignRunner } from './campaign.js';
import { loadConfig } from './config.js';
import { createMailer } from './mailer.js';
import { createScheduler, getZonedDateParts } from './scheduler.js';
import { isValidEmail, Store } from './store.js';
import { renderConfirmationEmail } from './template.js';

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
  });
  res.end(payload);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'X-Content-Type-Options': 'nosniff',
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

function renderSignupPage(config) {
  const scheduleLabel = `${String(config.sendMonth).padStart(2, '0')}-${String(config.sendDay).padStart(2, '0')} at ${config.sendTime} (${config.timezone})`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(config.fromName)} — December 25 Email List</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;padding:24px}
    .card{max-width:460px;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:32px;box-shadow:0 8px 30px rgba(0,0,0,.06)}
    h1{margin:0 0 8px;font-size:24px;color:#0f3d2e}
    .lead{margin:0 0 24px;font-size:15px;line-height:1.5;color:#4b5563}
    label{display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:#374151}
    input[type="text"],input[type="email"]{width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:15px;margin-bottom:16px}
    .consent{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.4;color:#4b5563;margin-bottom:20px;font-weight:400}
    button{width:100%;padding:12px 16px;border:0;border-radius:8px;background:#0f3d2e;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
    button:hover{background:#14523e}
    .note{margin-top:16px;font-size:12px;color:#6b7280;text-align:center}
    #msg{margin-top:14px;font-size:14px;text-align:center;min-height:20px}
    .ok{color:#065f46}.err{color:#991b1b}
  </style>
</head>
<body>
  <main class="card">
    <h1>December 25 Greeting List</h1>
    <p class="lead">Subscribe to receive one holiday email every year on <strong>${escapeHtml(scheduleLabel)}</strong>. Double opt-in and one-click unsubscribe included.</p>
    <form id="sub-form">
      <label for="name">Name (optional)</label>
      <input id="name" name="name" type="text" placeholder="Alex" autocomplete="name" />
      <label for="email">Email address</label>
      <input id="email" name="email" type="email" placeholder="alex@example.com" required autocomplete="email" />
      <label class="consent">
        <input id="consent" name="consent" type="checkbox" required />
        <span>I explicitly opt in to receive an annual December 25 email from ${escapeHtml(config.fromName)}.</span>
      </label>
      <button type="submit">Subscribe</button>
    </form>
    <div id="msg" role="status"></div>
    <p class="note">We never send unsolicited bulk email. You can unsubscribe anytime.</p>
  </main>
  <script>
    const form = document.getElementById('sub-form');
    const msg = document.getElementById('msg');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.className = '';
      msg.textContent = 'Submitting...';
      try {
        const res = await fetch('/api/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: document.getElementById('name').value,
            email: document.getElementById('email').value,
            consent: document.getElementById('consent').checked,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Subscription failed');
        msg.className = 'ok';
        msg.textContent = data.message;
        form.reset();
      } catch (err) {
        msg.className = 'err';
        msg.textContent = err.message;
      }
    });
  </script>
</body>
</html>`;
}

export function createApp({ config = loadConfig(), logger = console } = {}) {
  const store = new Store(config.subscribersFile, config.deliveryLogFile);
  const mailer = createMailer(config);
  const campaignRunner = new CampaignRunner({ config, store, mailer, logger });
  const scheduler = createScheduler({ config, campaignRunner, store, logger });
  const allowSubscribe = createRateLimiter(20, 60_000);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', config.baseUrl);
      const { pathname, searchParams } = url;

      if (req.method === 'GET' && pathname === '/') {
        return sendHtml(res, 200, renderSignupPage(config));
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
