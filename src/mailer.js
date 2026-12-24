import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';

function sanitizeHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeHeaderWord(value) {
  const clean = sanitizeHeader(value);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64(text) {
  const b64 = Buffer.from(String(text || ''), 'utf8').toString('base64');
  return b64.match(/.{1,76}/g)?.join('\r\n') || '';
}

function dotStuff(mimeMessage) {
  return mimeMessage
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

export function buildMimeMessage({ fromName, fromEmail, replyTo, to, subject, text, html, unsubscribeUrl }) {
  const boundary = `----=_Dec25_${crypto.randomBytes(12).toString('hex')}`;
  const domain = sanitizeHeader(fromEmail).split('@')[1] || 'localhost';
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const formattedFrom = fromName
    ? `${encodeHeaderWord(fromName)} <${sanitizeHeader(fromEmail)}>`
    : sanitizeHeader(fromEmail);

  const headers = [
    `From: ${formattedFrom}`,
    `To: ${sanitizeHeader(to)}`,
    `Subject: ${encodeHeaderWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];

  if (replyTo) {
    headers.push(`Reply-To: ${sanitizeHeader(replyTo)}`);
  }

  if (unsubscribeUrl) {
    const safeUrl = sanitizeHeader(unsubscribeUrl);
    headers.push(`List-Unsubscribe: <${safeUrl}>`);
    headers.push('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  }

  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(html),
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');

  return {
    messageId,
    raw: `${headers.join('\r\n')}\r\n\r\n${body}`,
  };
}

class SmtpSession {
  constructor(socket, timeoutMs = 15000) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.queue = [];
    this.waiter = null;

    this.onData = (chunk) => {
      this.buffer += chunk.toString('utf8');
      this._flush();
    };
    this.onError = (err) => {
      if (this.waiter) {
        const { reject, timer } = this.waiter;
        this.waiter = null;
        clearTimeout(timer);
        reject(err);
      }
    };
    this.onClose = () => {
      if (this.waiter) {
        const { reject, timer } = this.waiter;
        this.waiter = null;
        clearTimeout(timer);
        reject(new Error('SMTP connection closed unexpectedly'));
      }
    };

    this._attach(socket);
  }

  _attach(socket) {
    this.socket = socket;
    this.socket.on('data', this.onData);
    this.socket.on('error', this.onError);
    this.socket.on('close', this.onClose);
  }

  _detach() {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
  }

  upgradeTls(host) {
    this._detach();
    const rawSocket = this.socket;
    return new Promise((resolve, reject) => {
      const tlsSocket = tls.connect({ socket: rawSocket, servername: host }, () => {
        this._attach(tlsSocket);
        resolve();
      });
      tlsSocket.once('error', reject);
    });
  }

  _flush() {
    while (true) {
      const lines = this.buffer.split('\r\n');
      let completeIdx = -1;
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (/^\d{3} /.test(lines[i])) {
          completeIdx = i;
          break;
        }
      }
      if (completeIdx === -1) break;
      const responseLines = lines.slice(0, completeIdx + 1);
      this.buffer = lines.slice(completeIdx + 1).join('\r\n');
      const response = {
        code: Number.parseInt(responseLines[responseLines.length - 1].slice(0, 3), 10),
        text: responseLines.join('\n'),
      };
      if (this.waiter) {
        const { resolve, timer } = this.waiter;
        this.waiter = null;
        clearTimeout(timer);
        resolve(response);
      } else {
        this.queue.push(response);
      }
    }
  }

  readResponse() {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error('SMTP response timed out'));
      }, this.timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  async command(cmd, expectedCodes) {
    this.socket.write(`${cmd}\r\n`);
    const res = await this.readResponse();
    if (expectedCodes && !expectedCodes.includes(res.code)) {
      throw new Error(`SMTP command "${cmd.split(' ')[0]}" failed (${res.code}): ${res.text}`);
    }
    return res;
  }

  async sendData(rawMime) {
    this.socket.write(`${dotStuff(rawMime)}\r\n.\r\n`);
    const res = await this.readResponse();
    if (res.code !== 250) {
      throw new Error(`SMTP DATA failed (${res.code}): ${res.text}`);
    }
    return res;
  }

  close() {
    try {
      this._detach();
      this.socket.end();
    } catch {
      // Ignore close errors.
    }
  }
}

async function connectSmtp({ host, port, secure }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.createConnection({ host, port });

    const onError = (err) => {
      socket.destroy();
      reject(err);
    };
    socket.once('error', onError);
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.off('error', onError);
      resolve(new SmtpSession(socket));
    });
  });
}

async function sendViaSmtp(config, mail) {
  if (!config.smtp.host) {
    throw new Error('SMTP_HOST is required when MAIL_MODE=smtp');
  }

  const { messageId, raw } = buildMimeMessage({
    fromName: config.fromName,
    fromEmail: config.fromEmail,
    replyTo: config.replyTo,
    ...mail,
  });

  const session = await connectSmtp(config.smtp);
  try {
    const greeting = await session.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting failed (${greeting.code}): ${greeting.text}`);
    }

    const ehloHost = config.fromEmail.split('@')[1] || 'localhost';
    let ehlo = await session.command(`EHLO ${ehloHost}`, [250]);

    if (!config.smtp.secure && /STARTTLS/i.test(ehlo.text)) {
      await session.command('STARTTLS', [220]);
      await session.upgradeTls(config.smtp.host);
      ehlo = await session.command(`EHLO ${ehloHost}`, [250]);
    }

    if (config.smtp.user && config.smtp.pass) {
      const authPlain = Buffer.from(`\0${config.smtp.user}\0${config.smtp.pass}`, 'utf8').toString('base64');
      await session.command(`AUTH PLAIN ${authPlain}`, [235]);
    }

    await session.command(`MAIL FROM:<${sanitizeHeader(config.fromEmail)}>`, [250]);
    await session.command(`RCPT TO:<${sanitizeHeader(mail.to)}>`, [250, 251]);
    await session.command('DATA', [354]);
    await session.sendData(raw);
    await session.command('QUIT', [221]).catch(() => {});

    return { provider: 'smtp', messageId };
  } finally {
    session.close();
  }
}

async function sendViaResend(config, mail) {
  if (!config.resendApiKey) {
    throw new Error('RESEND_API_KEY is required when MAIL_MODE=resend');
  }

  const headers = {};
  if (mail.unsubscribeUrl) {
    headers['List-Unsubscribe'] = `<${sanitizeHeader(mail.unsubscribeUrl)}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.fromName ? `${config.fromName} <${config.fromEmail}>` : config.fromEmail,
      to: [mail.to],
      reply_to: config.replyTo || undefined,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      headers,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }

  const payload = await res.json();
  return { provider: 'resend', messageId: payload.id || crypto.randomUUID() };
}

function writeDryRunEmail(config, mail, folderName) {
  const { messageId, raw } = buildMimeMessage({
    fromName: config.fromName,
    fromEmail: config.fromEmail,
    replyTo: config.replyTo,
    ...mail,
  });

  const targetDir = path.join(config.outboxDir, folderName);
  fs.mkdirSync(targetDir, { recursive: true });
  const safeRecipient = sanitizeHeader(mail.to).replace(/[^a-z0-9._-]+/gi, '_');
  const filePath = path.join(targetDir, `${Date.now()}-${safeRecipient}.eml`);
  fs.writeFileSync(filePath, raw, 'utf8');
  return { provider: 'dry-run', messageId, filePath };
}

export function createMailer(config) {
  return {
    async sendEmail(mail, { dryRun = config.mailMode === 'dry-run', folder = 'campaign' } = {}) {
      if (dryRun || config.mailMode === 'dry-run') {
        return writeDryRunEmail(config, mail, folder);
      }
      if (config.mailMode === 'resend') {
        return sendViaResend(config, mail);
      }
      if (config.mailMode === 'smtp') {
        return sendViaSmtp(config, mail);
      }
      throw new Error(`Unsupported mail mode: ${config.mailMode}`);
    },
  };
}
