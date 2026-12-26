import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return normalized.length <= 254 && EMAIL_RE.test(normalized);
}

function randomToken() {
  return crypto.randomBytes(24).toString('hex');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export class Store {
  constructor(subscribersFile, deliveryLogFile, templateFile) {
    this.subscribersFile = subscribersFile;
    this.deliveryLogFile = deliveryLogFile;
    this.templateFile = templateFile || path.join(path.dirname(subscribersFile), 'template.json');
    ensureDir(path.dirname(subscribersFile));
    ensureDir(path.dirname(deliveryLogFile));
    ensureDir(path.dirname(this.templateFile));
  }

  listSubscribers() {
    return readJson(this.subscribersFile, []);
  }

  saveSubscribers(list) {
    writeJsonAtomic(this.subscribersFile, list);
  }

  getActiveSubscribers() {
    return this.listSubscribers().filter((sub) => sub.status === 'subscribed');
  }

  getStats() {
    const subs = this.listSubscribers();
    const counts = { total: subs.length, subscribed: 0, pending: 0, unsubscribed: 0 };
    for (const sub of subs) {
      if (sub.status in counts) counts[sub.status] += 1;
    }
    return counts;
  }

  addOrUpdateSubscriber({ email, name = '', consentSource = 'web-signup', preConfirmed = false }) {
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) {
      throw new Error(`Invalid email address: "${email}"`);
    }

    const now = new Date().toISOString();
    const cleanName = String(name || '').trim().slice(0, 120);
    const list = this.listSubscribers();
    const existing = list.find((item) => item.email === normalized);

    if (existing) {
      if (existing.status === 'subscribed') {
        return { subscriber: existing, created: false, alreadySubscribed: true };
      }
      existing.name = cleanName || existing.name;
      existing.consentSource = consentSource;
      existing.updatedAt = now;
      if (preConfirmed) {
        existing.status = 'subscribed';
        existing.consentedAt = now;
        existing.confirmToken = null;
      } else {
        existing.status = 'pending';
        existing.confirmToken = randomToken();
      }
      if (!existing.unsubscribeToken) {
        existing.unsubscribeToken = randomToken();
      }
      this.saveSubscribers(list);
      return { subscriber: existing, created: false, alreadySubscribed: false };
    }

    const subscriber = {
      id: crypto.randomUUID(),
      email: normalized,
      name: cleanName,
      status: preConfirmed ? 'subscribed' : 'pending',
      consentSource,
      consentedAt: preConfirmed ? now : null,
      confirmToken: preConfirmed ? null : randomToken(),
      unsubscribeToken: randomToken(),
      createdAt: now,
      updatedAt: now,
    };

    list.push(subscriber);
    this.saveSubscribers(list);
    return { subscriber, created: true, alreadySubscribed: false };
  }

  confirmByToken(token) {
    if (!token) return null;
    const list = this.listSubscribers();
    const match = list.find((item) => item.confirmToken && item.confirmToken === token);
    if (!match) return null;
    const now = new Date().toISOString();
    match.status = 'subscribed';
    match.consentedAt = now;
    match.confirmToken = null;
    match.updatedAt = now;
    this.saveSubscribers(list);
    return match;
  }

  unsubscribeByToken(token) {
    if (!token) return null;
    const list = this.listSubscribers();
    const match = list.find((item) => item.unsubscribeToken && item.unsubscribeToken === token);
    if (!match) return null;
    match.status = 'unsubscribed';
    match.confirmToken = null;
    match.updatedAt = new Date().toISOString();
    this.saveSubscribers(list);
    return match;
  }

  unsubscribeById(id) {
    if (!id) return null;
    const list = this.listSubscribers();
    const match = list.find((item) => item.id === id);
    if (!match) return null;
    match.status = 'unsubscribed';
    match.confirmToken = null;
    match.updatedAt = new Date().toISOString();
    this.saveSubscribers(list);
    return match;
  }

  deleteById(id) {
    if (!id) return false;
    const list = this.listSubscribers();
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) return false;
    this.saveSubscribers(next);
    return true;
  }

  getDeliveryLog() {
    return readJson(this.deliveryLogFile, {});
  }

  getYearDeliveryMap(year) {
    const log = this.getDeliveryLog();
    return log[String(year)] || {};
  }

  recordDelivery(year, email, entry) {
    const log = this.getDeliveryLog();
    const key = String(year);
    if (!log[key]) log[key] = {};
    log[key][normalizeEmail(email)] = {
      ...entry,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.deliveryLogFile, log);
  }

  getTemplate() {
    if (!fs.existsSync(this.templateFile)) return null;
    const data = readJson(this.templateFile, null);
    return data && typeof data === 'object' ? data : null;
  }

  saveTemplate(fields) {
    const clean = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
    const template = {
      subject: clean(fields.subject, 200),
      headline: clean(fields.headline, 120),
      subtitle: clean(fields.subtitle, 160),
      greeting: clean(fields.greeting, 120),
      body: clean(fields.body, 4000),
      closing: clean(fields.closing, 500),
      signOff: clean(fields.signOff, 120),
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.templateFile, template);
    return template;
  }

  resetTemplate() {
    if (fs.existsSync(this.templateFile)) {
      fs.unlinkSync(this.templateFile);
    }
  }
}
