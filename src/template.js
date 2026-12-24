function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderDec25Email({ subscriber, config, year }) {
  const displayName = subscriber.name ? subscriber.name.trim() : 'friend';
  const safeName = escapeHtml(displayName);
  const safeFromName = escapeHtml(config.fromName);
  const safeAddress = escapeHtml(config.mailingAddress);
  const unsubscribeUrl = `${config.baseUrl}/unsubscribe?token=${encodeURIComponent(subscriber.unsubscribeToken)}`;
  const safeUnsubscribeUrl = escapeHtml(unsubscribeUrl);
  const subject = config.emailSubject;

  const text = [
    `Hi ${displayName},`,
    '',
    `Wishing you a warm, joyful December 25th and a wonderful year ahead in ${Number(year) + 1}!`,
    '',
    'Thank you for subscribing to our annual holiday message.',
    '',
    `Warm regards,`,
    config.fromName,
    '',
    '---',
    config.mailingAddress,
    `Unsubscribe anytime: ${unsubscribeUrl}`,
  ].join('\n');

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
              <h1 style="margin:0;font-size:24px;font-weight:700;letter-spacing:-0.01em;">Happy December 25!</h1>
              <p style="margin:8px 0 0;font-size:14px;color:#d1fae5;">Season's Greetings ${escapeHtml(String(year))}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Hi ${safeName},</p>
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">
                Wishing you a warm, peaceful, and joyful December 25th, along with health and happiness in ${Number(year) + 1}!
              </p>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#4b5563;">
                Thank you for opting in to receive our annual holiday note.
              </p>
              <p style="margin:0;font-size:16px;line-height:1.6;">
                Warm regards,<br />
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
