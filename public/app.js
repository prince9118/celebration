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

function startCountdown(schedule) {
  const daysEl = document.getElementById('cd-days');
  const hoursEl = document.getElementById('cd-hours');
  const minsEl = document.getElementById('cd-mins');
  const secsEl = document.getElementById('cd-secs');
  const headingEl = document.getElementById('countdown-heading');
  const { targetMs, year } = getNextScheduleTimestamp(schedule);

  headingEl.textContent = `Countdown to ${MONTH_NAMES[schedule.month - 1]} ${schedule.day}, ${year} (${schedule.time})`;

  function update() {
    const diffMs = Math.max(0, targetMs - Date.now());
    const totalSecs = Math.floor(diffMs / 1000);
    const days = Math.floor(totalSecs / 86400);
    const hours = Math.floor((totalSecs % 86400) / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;

    daysEl.textContent = String(days);
    hoursEl.textContent = pad2(hours);
    minsEl.textContent = pad2(mins);
    secsEl.textContent = pad2(secs);
  }

  update();
  setInterval(update, 1000);
}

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
