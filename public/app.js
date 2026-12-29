const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function getZonedOffsetMs(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return asUtc - date.getTime();
}

function getNextScheduleTimestamp(schedule) {
  const now = new Date();
  const [hour, minute] = schedule.time.split(':').map(Number);
  const currentYear = now.getUTCFullYear();

  for (const year of [currentYear, currentYear + 1]) {
    const naiveUtc = Date.UTC(year, schedule.month - 1, schedule.day, hour, minute, 0);
    const offset = getZonedOffsetMs(new Date(naiveUtc), schedule.timezone);
    const targetMs = naiveUtc - offset;
    if (targetMs > now.getTime()) {
      return { targetMs, year };
    }
  }
  return { targetMs: now.getTime(), year: currentYear };
}

function pad2(value) {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

let activeSchedule = null;
let countdownMode = 'xmas';
let countdownTimer = null;

function renderCountdown() {
  if (!activeSchedule) return;
  const daysEl = document.getElementById('cd-days');
  const hoursEl = document.getElementById('cd-hours');
  const minsEl = document.getElementById('cd-mins');
  const secsEl = document.getElementById('cd-secs');
  const headingEl = document.getElementById('countdown-heading');

  const targetSchedule = countdownMode === 'ny'
    ? { month: 1, day: 1, time: '00:00', timezone: activeSchedule.timezone }
    : activeSchedule;

  const { targetMs, year } = getNextScheduleTimestamp(targetSchedule);
  headingEl.textContent = countdownMode === 'ny'
    ? `Countdown to New Year ${year} (Jan 1, 00:00)`
    : `Countdown to ${MONTH_NAMES[targetSchedule.month - 1]} ${targetSchedule.day}, ${year} (${targetSchedule.time})`;

  const diffMs = Math.max(0, targetMs - Date.now());
  const totalSecs = Math.floor(diffMs / 1000);
  daysEl.textContent = String(Math.floor(totalSecs / 86400));
  hoursEl.textContent = pad2(Math.floor((totalSecs % 86400) / 3600));
  minsEl.textContent = pad2(Math.floor((totalSecs % 3600) / 60));
  secsEl.textContent = pad2(totalSecs % 60);
}

function startCountdown(schedule) {
  activeSchedule = schedule;
  renderCountdown();
  if (!countdownTimer) {
    countdownTimer = setInterval(renderCountdown, 1000);
  }
}

document.getElementById('cd-mode-xmas')?.addEventListener('click', () => {
  countdownMode = 'xmas';
  document.getElementById('cd-mode-xmas').classList.add('active');
  document.getElementById('cd-mode-ny').classList.remove('active');
  renderCountdown();
});

document.getElementById('cd-mode-ny')?.addEventListener('click', () => {
  countdownMode = 'ny';
  document.getElementById('cd-mode-ny').classList.add('active');
  document.getElementById('cd-mode-xmas').classList.remove('active');
  renderCountdown();
});

async function loadPublicInfo() {
  try {
    const res = await fetch('/api/public/info');
    if (!res.ok) return;
    const info = await res.json();

    document.getElementById('brand-name').textContent = info.fromName;
    document.getElementById('consent-sender').textContent = info.fromName;
    document.getElementById('tz-label').textContent = info.schedule.timezone;

    const monthLabel = MONTH_NAMES[info.schedule.month - 1] || `Month ${info.schedule.month}`;
    document.getElementById('schedule-text').textContent =
      `${monthLabel} ${info.schedule.day} at ${info.schedule.time} (${info.schedule.timezone})`;

    const count = info.subscribedCount;
    document.getElementById('subscriber-count-badge').textContent =
      `${count} confirmed subscriber${count === 1 ? '' : 's'}`;
    document.getElementById('mode-badge').textContent = `Mode: ${info.mailMode}`;

    if (info.memo) {
      const year = info.currentLocal?.year || new Date().getFullYear();
      const fill = (text) =>
        String(text || '')
          .replace(/\{\{\s*year\s*\}\}/g, String(year))
          .replace(/\{\{\s*nextYear\s*\}\}/g, String(year + 1))
          .replace(/\{\{\s*fromName\s*\}\}/g, info.fromName);
      if (info.memo.headline) document.getElementById('memo-headline').textContent = fill(info.memo.headline);
      if (info.memo.subtitle) document.getElementById('memo-subtitle').textContent = fill(info.memo.subtitle);
      if (info.memo.body) document.getElementById('memo-body').textContent = fill(info.memo.body);
      document.getElementById('memo-signoff').textContent = `${fill(info.memo.signOff || 'Warm regards,')} ${info.fromName}`;
    }

    startCountdown(info.schedule);
  } catch (err) {
    console.error('Failed to load service info:', err);
  }
}

function showFeedback(type, message) {
  const el = document.getElementById('form-feedback');
  el.className = `alert alert-${type}`;
  el.textContent = message;
}

const form = document.getElementById('subscribe-form');
const submitBtn = document.getElementById('submit-btn');
const emailInput = document.getElementById('email');
const emailHint = document.getElementById('email-hint');
const snowToggleBtn = document.getElementById('snow-toggle-btn');

if (snowToggleBtn) {
  snowToggleBtn.addEventListener('click', () => {
    const canvas = document.getElementById('snow-canvas');
    if (!canvas) return;
    const isHidden = canvas.classList.toggle('hidden');
    snowToggleBtn.setAttribute('aria-pressed', String(!isHidden));
    snowToggleBtn.textContent = isHidden ? 'Snow: Off' : 'Snow: On';
  });
}

let emailCheckTimer = null;
emailInput.addEventListener('input', () => {
  clearTimeout(emailCheckTimer);
  const value = emailInput.value.trim();
  if (!value || !value.includes('@')) {
    emailHint.className = 'field-hint';
    emailHint.textContent = '';
    return;
  }
  emailCheckTimer = setTimeout(async () => {
    try {
      const res = await fetch('/api/email/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: value, checkMx: false }),
      });
      const data = await res.json();
      emailHint.textContent = '';
      if (data.suggestion) {
        emailHint.className = 'field-hint warn';
        emailHint.append('Did you mean ');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'suggestion-btn';
        btn.textContent = data.suggestion;
        btn.addEventListener('click', () => {
          emailInput.value = data.suggestion;
          emailHint.className = 'field-hint ok';
          emailHint.textContent = 'Email updated.';
        });
        emailHint.append(btn, '?');
      } else if (!data.valid && data.reason) {
        emailHint.className = 'field-hint warn';
        emailHint.textContent = data.reason;
      } else if (data.valid) {
        emailHint.className = 'field-hint ok';
        emailHint.textContent = 'Looks good!';
      }
    } catch {
      // Ignore transient check errors
    }
  }, 300);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('name').value.trim();
  const email = document.getElementById('email').value.trim();
  const consent = document.getElementById('consent').checked;

  if (!email) {
    showFeedback('error', 'Please enter a valid email address.');
    return;
  }
  if (!consent) {
    showFeedback('error', 'Please check the consent box to opt in.');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Submitting...';

  try {
    const res = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, consent }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Subscription failed. Please try again.');
    }
    showFeedback('success', data.message);
    form.reset();
    loadPublicInfo();
  } catch (err) {
    showFeedback('error', err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Subscribe for Dec 25';
  }
});

loadPublicInfo();
