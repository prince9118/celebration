import dns from 'node:dns/promises';
import { isValidEmail, normalizeEmail } from './store.js';
import { renderConfirmationEmail, renderDec25Email } from './template.js';

const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  'guerrillamail.com',
  'mailinator.com',
  'tempmail.com',
  'throwawaymail.com',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
]);

const ROLE_PREFIXES = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'postmaster',
  'mailer-daemon',
  'abuse',
  'hostmaster',
]);

const DOMAIN_TYPOS = {
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'outlok.com': 'outlook.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
};

export async function defaultResolveMx(domain) {
  return dns.resolveMx(domain);
}

/**
 * Check an email address for syntax, disposable domain, common typos,
 * role-based prefixes, and optionally DNS MX records.
 */
export async function checkEmail(
  rawEmail,
  { checkMx = true, resolveMx = defaultResolveMx } = {}
) {
  const email = normalizeEmail(rawEmail);
  const result = {
    email,
    valid: false,
    checks: {
      syntax: false,
      disposable: false,
      roleBased: false,
      mx: null,
    },
    suggestion: null,
    reason: null,
  };

  if (!isValidEmail(email)) {
    result.reason = 'Invalid email syntax';
    return result;
  }
  result.checks.syntax = true;

  const [localPart, domain] = email.split('@');

  if (DOMAIN_TYPOS[domain]) {
    result.suggestion = `${localPart}@${DOMAIN_TYPOS[domain]}`;
  }

  if (DISPOSABLE_DOMAINS.has(domain)) {
    result.checks.disposable = true;
    result.reason = 'Disposable email domains are not allowed';
    return result;
  }

  if (ROLE_PREFIXES.has(localPart)) {
    result.checks.roleBased = true;
  }

  if (checkMx) {
    try {
      const records = await resolveMx(domain);
      const hasMx = Array.isArray(records) && records.length > 0;
      result.checks.mx = hasMx;
      if (!hasMx) {
        result.reason = `No MX records found for domain "${domain}"`;
        return result;
      }
    } catch (err) {
      if (err && (err.code === 'ENOTFOUND' || err.code === 'ENODATA')) {
        result.checks.mx = false;
        result.reason = `Domain "${domain}" cannot receive email (${err.code})`;
        return result;
      }
      // DNS lookup unavailable (e.g. offline/sandbox); do not hard-fail syntax-valid emails.
      result.checks.mx = 'unavailable';
    }
  }

  result.valid = true;
  return result;
}

/**
 * Check and process an email address:
 * - "verify": check only
 * - "subscribe": check, add to store, and send confirmation (unless preConfirmed)
 * - "send-test": check, render Dec 25 email, and send via mailer
 */
export async function processEmail(
  { email, name = '', action = 'verify', preConfirmed = false, consentSource = 'email-processor', year },
  { config, store, mailer, checkMx = true, resolveMx = defaultResolveMx }
) {
  const check = await checkEmail(email, { checkMx, resolveMx });
  if (!check.valid) {
    return { ok: false, action, check, processed: false };
  }

  if (action === 'verify') {
    return { ok: true, action, check, processed: true };
  }

  if (action === 'subscribe') {
    const { subscriber, created, alreadySubscribed } = store.addOrUpdateSubscriber({
      email: check.email,
      name,
      consentSource,
      preConfirmed: Boolean(preConfirmed),
    });

    let mailResult = null;
    if (!preConfirmed && !alreadySubscribed) {
      const confirmation = renderConfirmationEmail({ subscriber, config });
      mailResult = await mailer.sendEmail(
        {
          to: subscriber.email,
          subject: confirmation.subject,
          text: confirmation.text,
          html: confirmation.html,
          unsubscribeUrl: confirmation.unsubscribeUrl,
        },
        { folder: 'confirmations' }
      );
    }

    return {
      ok: true,
      action,
      check,
      processed: true,
      subscriber: {
        email: subscriber.email,
        name: subscriber.name,
        status: subscriber.status,
      },
      created,
      alreadySubscribed,
      mailResult,
    };
  }

  if (action === 'send-test') {
    const targetYear = Number(year || new Date().getUTCFullYear());
    const rendered = renderDec25Email({
      subscriber: {
        email: check.email,
        name: name || 'Test Recipient',
        unsubscribeToken: 'test-unsubscribe-token',
      },
      config,
      year: targetYear,
      template: store.getTemplate?.() || null,
    });

    const mailResult = await mailer.sendEmail(
      {
        to: check.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        unsubscribeUrl: rendered.unsubscribeUrl,
      },
      { folder: 'test-sends' }
    );

    return {
      ok: true,
      action,
      check,
      processed: true,
      year: targetYear,
      mailResult,
    };
  }

  throw new Error(`Unsupported email action "${action}". Use "verify", "subscribe", or "send-test".`);
}
