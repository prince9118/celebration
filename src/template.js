export const TEMPLATE_PLACEHOLDERS = [
  { token: '{{name}}', description: 'Subscriber name (falls back to "friend")' },
  { token: '{{year}}', description: 'Campaign year (e.g. 2026)' },
  { token: '{{nextYear}}', description: 'Following year (e.g. 2027)' },
  { token: '{{fromName}}', description: 'Configured sender name' },
];

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function interpolate(text, vars) {
  return String(text ?? '').replace(/\{\{\s*(name|year|nextYear|fromName)\s*\}\}/g, (_, key) => vars[key] ?? '');
}

function textToHtmlParagraphs(text, baseStyle) {
  const blocks = String(text || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  if (blocks.length === 0) return '';
  return blocks
    .map((block) => `<p style="${baseStyle}">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`)
    .join('\n              ');
}

export function getDefaultTemplate(config) {
  return {
    subject: config.emailSubject,
    headline: 'Happy December 25!',
    subtitle: "Season's Greetings {{year}}",
    greeting: 'Hi {{name}},',
    body: 'Wishing you a warm, peaceful, and joyful December 25th, along with health and happiness in {{nextYear}}!',
    closing: 'Thank you for opting in to receive our annual holiday note.',
    signOff: 'Warm regards,',
  };
}

export function resolveTemplate(config, customTemplate = null) {
  const defaults = getDefaultTemplate(config);
  if (!customTemplate || typeof customTemplate !== 'object') {
    return { ...defaults };
  }
  const resolved = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const val = customTemplate[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      resolved[key] = val.trim();
    }
  }
  if (customTemplate.updatedAt) {
    resolved.updatedAt = customTemplate.updatedAt;
  }
  return resolved;
}

export function renderDec25Email({ subscriber, config, year, template = null }) {
  const numYear = Number(year);
  const displayName = subscriber.name ? subscriber.name.trim() : 'friend';
  const vars = {
    name: displayName,
    year: String(numYear),
    nextYear: String(numYear + 1),
    fromName: config.fromName,
  };

  const active = resolveTemplate(config, template);
  const subject = interpolate(active.subject, vars);
  const headline = interpolate(active.headline, vars);
  const subtitle = interpolate(active.subtitle, vars);
  const greeting = interpolate(active.greeting, vars);
  const bodyText = interpolate(active.body, vars);
  const closing = interpolate(active.closing, vars);
  const signOff = interpolate(active.signOff, vars);

  const safeFromName = escapeHtml(config.fromName);
  const safeAddress = escapeHtml(config.mailingAddress);
  const unsubscribeUrl = `${config.baseUrl}/unsubscribe?token=${encodeURIComponent(subscriber.unsubscribeToken)}`;
  const safeUnsubscribeUrl = escapeHtml(unsubscribeUrl);

  const textParts = [greeting, '', bodyText];
  if (closing) textParts.push('', closing);
  textParts.push(
    '',
    signOff,
    config.fromName,
    '',
    '---',
    config.mailingAddress,
    `Unsubscribe anytime: ${unsubscribeUrl}`
  );
  const text = textParts.join('\n');

  const bodyHtml = textToHtmlParagraphs(bodyText, 'margin:0 0 16px;font-size:16px;line-height:1.6;');
  const closingHtml = closing
    ? `<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#4b5563;">${escapeHtml(closing).replace(/\n/g, '<br />')}</p>`
    : '';
  const subtitleHtml = subtitle
    ? `<p style="margin:8px 0 0;font-size:14px;color:#d1fae5;">${escapeHtml(subtitle)}</p>`
    : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
          <tr>
            <td style="background:#0f3d2e;color:#ffffff;padding:28px 32px;text-align:center;">
              <h1 style="margin:0;font-size:24px;font-weight:700;letter-spacing:-0.01em;">${escapeHtml(headline)}</h1>
              ${subtitleHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">${escapeHtml(greeting)}</p>
              ${bodyHtml}
              ${closingHtml}
              <p style="margin:0;font-size:16px;line-height:1.6;">
                ${escapeHtml(signOff)}<br />
                <strong>${safeFromName}</strong>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280;text-align:center;">
              <p style="margin:0 0 8px;">${safeAddress}</p>
              <p style="margin:0;">
                Don't want future holiday emails?
                <a href="${safeUnsubscribeUrl}" style="color:#0f3d2e;text-decoration:underline;">Unsubscribe with one click</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return {
    subject,
    text,
    html,
    unsubscribeUrl,
  };
}

export function renderConfirmationEmail({ subscriber, config }) {
  const displayName = subscriber.name ? subscriber.name.trim() : 'there';
  const confirmUrl = `${config.baseUrl}/confirm?token=${encodeURIComponent(subscriber.confirmToken)}`;
  const unsubscribeUrl = `${config.baseUrl}/unsubscribe?token=${encodeURIComponent(subscriber.unsubscribeToken)}`;
  const subject = 'Confirm your December 25 email subscription';

  const text = [
    `Hi ${displayName},`,
    '',
    'Please confirm your subscription to our annual December 25 holiday email by visiting:',
    confirmUrl,
    '',
    "If you didn't request this, you can safely ignore this message.",
    '',
    config.fromName,
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1f2937;padding:24px;">
  <p>Hi ${escapeHtml(displayName)},</p>
  <p>Please confirm your subscription to our annual December 25 holiday email:</p>
  <p><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 20px;background:#0f3d2e;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Confirm subscription</a></p>
  <p style="font-size:13px;color:#6b7280;">If you did not request this, you can safely ignore this message.</p>
  <p style="font-size:12px;color:#9ca3af;">${escapeHtml(config.fromName)} &middot; ${escapeHtml(config.mailingAddress)}</p>
</body>
</html>`;

  return { subject, text, html, confirmUrl, unsubscribeUrl };
}
