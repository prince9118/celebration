import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CampaignRunner } from '../src/campaign.js';
import { loadConfig } from '../src/config.js';
import { checkEmail, processEmail } from '../src/emailProcessor.js';
import { buildMimeMessage } from '../src/mailer.js';
import { shouldTriggerSchedule } from '../src/scheduler.js';
import { createApp } from '../src/server.js';
import { Store } from '../src/store.js';
import { renderDec25Email } from '../src/template.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dec25-mail-test-'));
}

test('store handles double opt-in, deduplication, and unsubscribe', () => {
  const dir = createTempDir();
  const store = new Store(path.join(dir, 'subs.json'), path.join(dir, 'log.json'));

  const first = store.addOrUpdateSubscriber({ email: 'Alice@Example.com', name: 'Alice' });
  assert.equal(first.created, true);
  assert.equal(first.subscriber.status, 'pending');
  assert.equal(first.subscriber.email, 'alice@example.com');
  assert.equal(store.getActiveSubscribers().length, 0);

  const confirmed = store.confirmByToken(first.subscriber.confirmToken);
  assert.equal(confirmed.status, 'subscribed');
  assert.equal(store.getActiveSubscribers().length, 1);

  const duplicate = store.addOrUpdateSubscriber({ email: 'alice@example.com', name: 'Alice Updated' });
  assert.equal(duplicate.alreadySubscribed, true);
  assert.equal(store.listSubscribers().length, 1);

  const unsub = store.unsubscribeByToken(confirmed.unsubscribeToken);
  assert.equal(unsub.status, 'unsubscribed');
  assert.equal(store.getActiveSubscribers().length, 0);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('template escapes HTML and includes unsubscribe URL and mailing address', () => {
  const config = loadConfig({
    BASE_URL: 'https://mail.example.org',
    FROM_NAME: 'Holiday Team',
    MAILING_ADDRESS: '42 Main St, City',
  });
  const rendered = renderDec25Email({
    subscriber: { email: 'user@example.com', name: '<script>alert(1)</script>', unsubscribeToken: 'tok123' },
    config,
    year: 2026,
  });

  assert.equal(rendered.html.includes('<script>'), false);
  assert.equal(rendered.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(rendered.html.includes('https://mail.example.org/unsubscribe?token=tok123'), true);
  assert.equal(rendered.text.includes('42 Main St, City'), true);
  assert.equal(rendered.text.includes('2027'), true);
});

test('MIME builder includes List-Unsubscribe and one-click POST headers', () => {
  const { messageId, raw } = buildMimeMessage({
    fromName: 'Holiday Team',
    fromEmail: 'hello@example.com',
    replyTo: 'reply@example.com',
    to: 'user@example.com',
    subject: 'Happy Dec 25! 🎄',
    text: 'Hello',
    html: '<p>Hello</p>',
    unsubscribeUrl: 'https://mail.example.org/unsubscribe?token=abc',
  });

  assert.match(messageId, /^<.+@example\.com>$/);
  assert.match(raw, /List-Unsubscribe: <https:\/\/mail\.example\.org\/unsubscribe\?token=abc>/);
  assert.match(raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.match(raw, /Subject: =\?UTF-8\?B\?/);
  assert.match(raw, /multipart\/alternative/);
});

test('scheduler triggers only on Dec 25 at or after configured time in timezone', () => {
  const config = loadConfig({
    SEND_MONTH: '12',
    SEND_DAY: '25',
    SEND_TIME: '09:00',
    TIMEZONE: 'Asia/Kolkata',
  });

  // 2026-12-25 03:29 UTC == 2026-12-25 08:59 IST (too early)
  assert.equal(shouldTriggerSchedule(new Date('2026-12-25T03:29:00Z'), config).shouldRun, false);

  // 2026-12-25 03:30 UTC == 2026-12-25 09:00 IST (exact trigger)
  assert.equal(shouldTriggerSchedule(new Date('2026-12-25T03:30:00Z'), config).shouldRun, true);

  // 2026-12-24 18:30 UTC == 2026-12-25 00:00 IST (too early)
  assert.equal(shouldTriggerSchedule(new Date('2026-12-24T18:30:00Z'), config).shouldRun, false);

  // 2026-12-26 04:00 UTC == 2026-12-26 09:30 IST (next day)
  assert.equal(shouldTriggerSchedule(new Date('2026-12-26T04:00:00Z'), config).shouldRun, false);
});

test('campaign runner is idempotent per year and skips already-sent subscribers', async () => {
  const dir = createTempDir();
  const config = loadConfig({
    DATA_DIR: path.join(dir, 'data'),
    OUTBOX_DIR: path.join(dir, 'outbox'),
    MAIL_MODE: 'smtp',
    RATE_LIMIT_PER_SEC: '100',
  });
  const store = new Store(config.subscribersFile, config.deliveryLogFile);
  store.addOrUpdateSubscriber({ email: 'a@example.com', name: 'A', preConfirmed: true });
  store.addOrUpdateSubscriber({ email: 'b@example.com', name: 'B', preConfirmed: true });
  store.addOrUpdateSubscriber({ email: 'pending@example.com', name: 'P', preConfirmed: false });

  const sentMessages = [];
  const fakeMailer = {
    async sendEmail(mail) {
      sentMessages.push(mail);
      return { provider: 'fake', messageId: `<${mail.to}>` };
    },
  };

  store.saveTemplate({
    subject: 'Custom Holiday Note {{year}}',
    headline: 'Joyful Season',
    subtitle: '',
    greeting: 'Hello {{name}},',
    body: 'Wishing you the best in {{nextYear}}.',
    closing: '',
    signOff: 'Warmly,',
  });

  const runner = new CampaignRunner({ config, store, mailer: fakeMailer, logger: { log() {} } });

  const firstRun = await runner.run({ year: 2026, dryRun: false });
  assert.equal(firstRun.eligible, 2);
  assert.equal(firstRun.sent, 2);
  assert.equal(firstRun.failed, 0);
  assert.deepEqual(sentMessages.map((m) => m.to), ['a@example.com', 'b@example.com']);
  assert.equal(sentMessages[0].subject, 'Custom Holiday Note 2026');
  assert.equal(sentMessages[0].html.includes('Hello A,'), true);

  const secondRun = await runner.run({ year: 2026, dryRun: false });
  assert.equal(secondRun.eligible, 0);
  assert.equal(secondRun.alreadySent, 2);
  assert.equal(secondRun.sent, 0);
  assert.equal(sentMessages.length, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('HTTP server end-to-end subscribe, confirm, admin status, and one-click unsubscribe', async () => {
  const dir = createTempDir();
  const config = loadConfig({
    DATA_DIR: path.join(dir, 'data'),
    OUTBOX_DIR: path.join(dir, 'outbox'),
    MAIL_MODE: 'dry-run',
    ADMIN_TOKEN: 'secret-test-token',
    PORT: '0',
  });
  const app = createApp({ config, logger: { log() {}, error() {} } });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    // Reject missing consent
    const noConsentRes = await fetch(`${baseUrl}/api/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', name: 'Alice', consent: false }),
    });
    assert.equal(noConsentRes.status, 400);

    // Accept valid opt-in
    const subRes = await fetch(`${baseUrl}/api/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', name: 'Alice', consent: true }),
    });
    assert.equal(subRes.status, 202);

    const stored = app.store.listSubscribers()[0];
    assert.equal(stored.status, 'pending');

    // Confirm subscription
    const confirmRes = await fetch(`${baseUrl}/confirm?token=${stored.confirmToken}`);
    assert.equal(confirmRes.status, 200);
    assert.equal(app.store.getActiveSubscribers().length, 1);

    // Unauthorized admin request rejected
    const unauthRes = await fetch(`${baseUrl}/api/admin/status`);
    assert.equal(unauthRes.status, 401);

    // Authorized admin status succeeds
    const statusRes = await fetch(`${baseUrl}/api/admin/status`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.subscribers.subscribed, 1);

    // One-click POST unsubscribe
    const unsubRes = await fetch(`${baseUrl}/unsubscribe?token=${stored.unsubscribeToken}`, {
      method: 'POST',
    });
    assert.equal(unsubRes.status, 200);
    assert.equal(app.store.getActiveSubscribers().length, 0);

    // Frontend pages & assets
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.equal(homeHtml.includes('Join the Holiday List'), true);

    const adminRes = await fetch(`${baseUrl}/admin`);
    assert.equal(adminRes.status, 200);
    assert.equal((await adminRes.text()).includes('Campaign Control Center'), true);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

    const infoRes = await fetch(`${baseUrl}/api/public/info`);
    assert.equal(infoRes.status, 200);
    const infoData = await infoRes.json();
    assert.equal(infoData.schedule.month, 12);
    assert.equal(infoData.schedule.day, 25);

    // Admin preview endpoint
    const previewRes = await fetch(`${baseUrl}/api/admin/preview?name=Maya&year=2026`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(previewRes.status, 200);
    const previewData = await previewRes.json();
    assert.equal(previewData.html.includes('Hi Maya,'), true);

    // Admin CSV import endpoint
    const importRes = await fetch(`${baseUrl}/api/admin/subscribers/import`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        consentSource: 'test-csv',
        csv: 'email,name\ncharlie@example.com,Charlie\nbad-email,Nope',
      }),
    });
    assert.equal(importRes.status, 200);
    const importData = await importRes.json();
    assert.equal(importData.added, 1);
    assert.equal(importData.invalid, 1);

    // Admin outbox listing & file inspection
    const outboxRes = await fetch(`${baseUrl}/api/admin/outbox`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(outboxRes.status, 200);
    const outboxData = await outboxRes.json();
    assert.equal(outboxData.files.length >= 1, true);

    const firstFile = outboxData.files[0];
    const fileRes = await fetch(
      `${baseUrl}/api/admin/outbox/file?folder=${encodeURIComponent(firstFile.folder)}&file=${encodeURIComponent(firstFile.file)}`,
      { headers: { Authorization: 'Bearer secret-test-token' } }
    );
    assert.equal(fileRes.status, 200);
    const fileData = await fileRes.json();
    assert.match(fileData.content, /MIME-Version: 1\.0/);

    // Path traversal blocked on outbox viewer
    const traversalRes = await fetch(`${baseUrl}/api/admin/outbox/file?folder=..&file=secret.eml`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(traversalRes.status, 400);

    // Custom template editor API: default -> draft preview -> save -> verify -> reset
    const getTplDefault = await fetch(`${baseUrl}/api/admin/template`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(getTplDefault.status, 200);
    const defaultData = await getTplDefault.json();
    assert.equal(defaultData.isCustom, false);

    // Draft preview does not persist
    const draftPreviewRes = await fetch(`${baseUrl}/api/admin/preview`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Riya',
        year: 2026,
        template: {
          subject: 'Cheers {{name}} for {{nextYear}}!',
          headline: 'Warm Wishes',
          greeting: 'Namaste {{name}},',
          body: 'Paragraph one.\n\nParagraph two with <img src=x onerror=alert(1)>.',
          closing: 'See you next year!',
          signOff: 'Best,',
        },
      }),
    });
    assert.equal(draftPreviewRes.status, 200);
    const draftPreview = await draftPreviewRes.json();
    assert.equal(draftPreview.subject, 'Cheers Riya for 2027!');
    assert.equal(draftPreview.html.includes('Namaste Riya,'), true);
    assert.equal(draftPreview.html.includes('<img'), false);
    assert.equal(draftPreview.html.includes('&lt;img src=x onerror=alert(1)&gt;'), true);
    assert.equal(draftPreview.text.includes('Paragraph one.'), true);

    // Save custom template
    const saveTplRes = await fetch(`${baseUrl}/api/admin/template`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer secret-test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject: 'Custom Subject {{year}}',
        headline: 'Merry Dec 25!',
        subtitle: 'From {{fromName}}',
        greeting: 'Hey {{name}},',
        body: 'Custom body for {{nextYear}}!',
        closing: 'Happy holidays.',
        signOff: 'Cheers,',
      }),
    });
    assert.equal(saveTplRes.status, 200);
    const savedTpl = await saveTplRes.json();
    assert.equal(savedTpl.isCustom, true);

    // GET preview uses saved custom template
    const savedPreviewRes = await fetch(`${baseUrl}/api/admin/preview?name=Dev&year=2026`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(savedPreviewRes.status, 200);
    const savedPreview = await savedPreviewRes.json();
    assert.equal(savedPreview.subject, 'Custom Subject 2026');
    assert.equal(savedPreview.html.includes('Hey Dev,'), true);
    assert.equal(savedPreview.html.includes('Custom body for 2027!'), true);

    // Reset template to default
    const resetTplRes = await fetch(`${baseUrl}/api/admin/template`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(resetTplRes.status, 200);
    const resetData = await resetTplRes.json();
    assert.equal(resetData.isCustom, false);

    // Validation rejects empty required field
    const badTplRes = await fetch(`${baseUrl}/api/admin/template`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer secret-test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ subject: ' ', headline: 'Hi', greeting: 'Hi', body: 'Hello' }),
    });
    assert.equal(badTplRes.status, 400);

    // Public email check endpoint
    const checkValidRes = await fetch(`${baseUrl}/api/email/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Alex@gmial.com', checkMx: false }),
    });
    assert.equal(checkValidRes.status, 200);
    const checkValid = await checkValidRes.json();
    assert.equal(checkValid.valid, true);
    assert.equal(checkValid.suggestion, 'alex@gmail.com');

    const checkDisposableRes = await fetch(`${baseUrl}/api/email/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'temp@mailinator.com', checkMx: false }),
    });
    assert.equal(checkDisposableRes.status, 422);
    const checkDisposable = await checkDisposableRes.json();
    assert.equal(checkDisposable.valid, false);
    assert.equal(checkDisposable.checks.disposable, true);

    // Admin email process endpoint (batch subscribe + send-test)
    const processBatchRes = await fetch(`${baseUrl}/api/admin/email/process`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'subscribe',
        preConfirmed: true,
        checkMx: false,
        emails: [
          { email: 'dana@example.com', name: 'Dana' },
          { email: 'bad-email', name: 'Bad' },
        ],
      }),
    });
    assert.equal(processBatchRes.status, 200);
    const processBatch = await processBatchRes.json();
    assert.equal(processBatch.total, 2);
    assert.equal(processBatch.valid, 1);
    assert.equal(processBatch.invalid, 1);

    // Admin CSV export
    const exportRes = await fetch(`${baseUrl}/api/admin/subscribers/export`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers.get('content-type') || '', /text\/csv/);
    const exportCsv = await exportRes.text();
    assert.equal(exportCsv.includes('dana@example.com'), true);

    // Admin unsubscribe & delete by ID
    const dana = app.store.listSubscribers().find((s) => s.email === 'dana@example.com');
    const adminUnsubRes = await fetch(`${baseUrl}/api/admin/subscribers/${dana.id}/unsubscribe`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(adminUnsubRes.status, 200);
    assert.equal((await adminUnsubRes.json()).status, 'unsubscribed');

    const adminDelRes = await fetch(`${baseUrl}/api/admin/subscribers/${dana.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(adminDelRes.status, 200);
    assert.equal(app.store.listSubscribers().some((s) => s.id === dana.id), false);

    // Admin delivery history endpoint
    const deliveriesRes = await fetch(`${baseUrl}/api/admin/deliveries?year=2026`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(deliveriesRes.status, 200);
    const deliveriesData = await deliveriesRes.json();
    assert.equal(deliveriesData.year, 2026);
    assert.equal(Array.isArray(deliveriesData.deliveries), true);

    // Readiness & security headers
    const readyRes = await fetch(`${baseUrl}/ready`);
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.headers.get('x-frame-options'), 'DENY');

    const readinessRes = await fetch(`${baseUrl}/api/admin/readiness`, {
      headers: { Authorization: 'Bearer secret-test-token' },
    });
    assert.equal(readinessRes.status, 200);
    const readiness = await readinessRes.json();
    assert.equal(readiness.ready, false);
    assert.equal(readiness.checks.length, 4);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('emailProcessor checks MX records, role-based addresses, and processes send-test', async () => {
  const dir = createTempDir();
  const config = loadConfig({
    DATA_DIR: path.join(dir, 'data'),
    OUTBOX_DIR: path.join(dir, 'outbox'),
    MAIL_MODE: 'dry-run',
  });
  const store = new Store(config.subscribersFile, config.deliveryLogFile, config.templateFile);
  const sent = [];
  const fakeMailer = {
    async sendEmail(mail) {
      sent.push(mail);
      return { provider: 'fake', messageId: '<test@example.com>' };
    },
  };

  const mxOk = await checkEmail('noreply@example.com', {
    checkMx: true,
    resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }],
  });
  assert.equal(mxOk.valid, true);
  assert.equal(mxOk.checks.mx, true);
  assert.equal(mxOk.checks.roleBased, true);

  const mxMissing = await checkEmail('user@no-such-domain.invalid', {
    checkMx: true,
    resolveMx: async () => {
      const err = new Error('not found');
      err.code = 'ENOTFOUND';
      throw err;
    },
  });
  assert.equal(mxMissing.valid, false);
  assert.equal(mxMissing.checks.mx, false);

  const processed = await processEmail(
    { email: 'friend@example.com', name: 'Sam', action: 'send-test', year: 2026 },
    { config, store, mailer: fakeMailer, checkMx: false }
  );
  assert.equal(processed.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'friend@example.com');

  fs.rmSync(dir, { recursive: true, force: true });
});
