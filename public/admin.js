const TOKEN_KEY = 'celebration_admin_token';

let allSubscribers = [];
let activeFilter = 'all';
let currentYear = new Date().getFullYear();

function getToken() {
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

function setToken(token) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

async function adminFetch(url, options = {}) {
  const token = getToken();
  const headers = {
    ...(options.headers || {}),
    Authorization: `Bearer ${token}`,
  };
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    setToken('');
    showLogin('Invalid or expired admin token. Please sign in again.');
    throw new Error('Unauthorized');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showLogin(errorMessage = '') {
  document.getElementById('login-view').classList.remove('hidden');
  document.getElementById('dashboard-view').classList.add('hidden');
  document.getElementById('logout-btn').classList.add('hidden');
  const errEl = document.getElementById('login-error');
  if (errorMessage) {
    errEl.textContent = errorMessage;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
}

function showDashboard() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('dashboard-view').classList.remove('hidden');
  document.getElementById('logout-btn').classList.remove('hidden');
}

function statusBadgeClass(status) {
  if (status === 'subscribed') return 'badge-success';
  if (status === 'pending') return 'badge-warning';
  if (status === 'unsubscribed') return 'badge-muted';
  return 'badge-muted';
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function renderSubscribers() {
  const tbody = document.getElementById('subscribers-tbody');
  const query = document.getElementById('subscriber-search').value.trim().toLowerCase();

  const filtered = allSubscribers.filter((sub) => {
    if (activeFilter !== 'all' && sub.status !== activeFilter) return false;
    if (!query) return true;
    return (
      sub.email.toLowerCase().includes(query) ||
      (sub.name || '').toLowerCase().includes(query) ||
      (sub.consentSource || '').toLowerCase().includes(query)
    );
  });

  tbody.textContent = '';

  if (filtered.length === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'empty-state';
    cell.textContent = allSubscribers.length === 0
      ? 'No subscribers yet. Sign up on the public page or import a CSV.'
      : 'No subscribers match the current filter.';
    row.appendChild(cell);
    tbody.appendChild(row);
    return;
  }

  for (const sub of filtered) {
    const row = document.createElement('tr');

    const emailTd = document.createElement('td');
    emailTd.textContent = sub.email;
    emailTd.style.fontWeight = '600';

    const nameTd = document.createElement('td');
    nameTd.textContent = sub.name || '—';

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${statusBadgeClass(sub.status)}`;
    badge.textContent = sub.status;
    statusTd.appendChild(badge);

    const sourceTd = document.createElement('td');
    sourceTd.textContent = sub.consentSource || '—';

    const updatedTd = document.createElement('td');
    updatedTd.textContent = formatDate(sub.updatedAt || sub.createdAt);

    row.append(emailTd, nameTd, statusTd, sourceTd, updatedTd);
    tbody.appendChild(row);
  }
}

async function loadStatus() {
  const year = Number(document.getElementById('campaign-year').value || currentYear);
  const data = await adminFetch(`/api/admin/status?year=${encodeURIComponent(year)}`);
  currentYear = data.campaign.year;

  document.getElementById('admin-mode-badge').textContent = `Mode: ${data.mailMode}`;
  document.getElementById('schedule-summary').textContent =
    `Scheduled for ${String(data.schedule.month).padStart(2, '0')}-${String(data.schedule.day).padStart(2, '0')} at ${data.schedule.time} (${data.schedule.timezone})`;

  document.getElementById('kpi-total').textContent = String(data.subscribers.total);
  document.getElementById('kpi-subscribed').textContent = String(data.subscribers.subscribed);
  document.getElementById('kpi-pending').textContent = String(data.subscribers.pending);
  document.getElementById('kpi-unsubscribed').textContent = String(data.subscribers.unsubscribed);
  document.getElementById('kpi-sent-label').textContent = `Sent (${data.campaign.year})`;
  document.getElementById('kpi-sent').textContent = String(data.campaign.sent);
  document.getElementById('kpi-failed').textContent = String(data.campaign.failed);
  document.getElementById('campaign-lock-badge').textContent = data.campaign.isRunning ? 'Running' : 'Idle';

  const dryRunBox = document.getElementById('campaign-dry-run');
  if (data.mailMode === 'dry-run') {
    dryRunBox.checked = true;
  }
}

async function loadSubscribers() {
  const data = await adminFetch('/api/admin/subscribers');
  allSubscribers = data.subscribers || [];
  renderSubscribers();
}

async function loadPreview() {
  const name = document.getElementById('preview-name').value.trim() || 'Alex';
  const year = document.getElementById('campaign-year').value || currentYear;
  const data = await adminFetch(
    `/api/admin/preview?name=${encodeURIComponent(name)}&year=${encodeURIComponent(year)}`
  );
  document.getElementById('preview-subject').textContent = data.subject;
  document.getElementById('preview-frame').srcdoc = data.html;
}

async function loadOutbox() {
  const data = await adminFetch('/api/admin/outbox');
  const files = data.files || [];
  document.getElementById('outbox-count-badge').textContent =
    `${files.length} file${files.length === 1 ? '' : 's'}`;

  const listEl = document.getElementById('outbox-list');
  listEl.textContent = '';

  if (files.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No .eml previews yet.';
    listEl.appendChild(empty);
    return;
  }

  for (const item of files) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'outbox-item';

    const title = document.createElement('div');
    title.className = 'outbox-item-name';
    title.textContent = `${item.folder}/${item.file}`;

    const meta = document.createElement('div');
    meta.className = 'outbox-item-meta';
    meta.textContent = `${Math.ceil(item.size / 1024)} KB · ${formatDate(item.modifiedAt)}`;

    btn.append(title, meta);
    btn.addEventListener('click', async () => {
      listEl.querySelectorAll('.outbox-item').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
      const viewer = document.getElementById('outbox-viewer');
      viewer.textContent = 'Loading...';
      try {
        const res = await adminFetch(
          `/api/admin/outbox/file?folder=${encodeURIComponent(item.folder)}&file=${encodeURIComponent(item.file)}`
        );
        viewer.textContent = res.content;
      } catch (err) {
        viewer.textContent = `Error loading file: ${err.message}`;
      }
    });

    listEl.appendChild(btn);
  }
}

async function refreshAll() {
  await Promise.all([loadStatus(), loadSubscribers(), loadPreview(), loadOutbox()]);
}

// Event wiring
document.getElementById('campaign-year').value = String(currentYear);

document.getElementById('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = document.getElementById('token-input').value.trim();
  if (!token) return;
  const loginBtn = document.getElementById('login-btn');
  loginBtn.disabled = true;
  loginBtn.textContent = 'Signing in...';
  setToken(token);

  try {
    await refreshAll();
    showDashboard();
    document.getElementById('token-input').value = '';
  } catch (err) {
    if (err.message !== 'Unauthorized') {
      showLogin(err.message);
    }
  } finally {
    loginBtn.disabled = false;
    loginBtn.textContent = 'Unlock Dashboard';
  }
});

document.getElementById('logout-btn').addEventListener('click', () => {
  setToken('');
  showLogin();
});

document.getElementById('refresh-btn').addEventListener('click', () => {
  refreshAll().catch(console.error);
});

document.getElementById('preview-refresh-btn').addEventListener('click', () => {
  loadPreview().catch(console.error);
});

document.getElementById('toggle-import-btn').addEventListener('click', () => {
  document.getElementById('import-panel').classList.toggle('hidden');
});

document.getElementById('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const csv = document.getElementById('import-csv').value.trim();
  const consentSource = document.getElementById('import-source').value.trim() || 'admin-csv-optin';
  const statusEl = document.getElementById('import-status');
  if (!csv) {
    statusEl.textContent = 'Paste at least one CSV line.';
    return;
  }

  const btn = document.getElementById('import-submit-btn');
  btn.disabled = true;
  statusEl.textContent = 'Importing...';
  try {
    const res = await adminFetch('/api/admin/subscribers/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv, consentSource }),
    });
    statusEl.textContent = `Added: ${res.added}, skipped: ${res.skipped}, invalid: ${res.invalid}`;
    document.getElementById('import-csv').value = '';
    await Promise.all([loadStatus(), loadSubscribers()]);
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('campaign-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const year = Number(document.getElementById('campaign-year').value);
  const limitRaw = document.getElementById('campaign-limit').value.trim();
  const dryRun = document.getElementById('campaign-dry-run').checked;
  const resultEl = document.getElementById('campaign-result');
  const btn = document.getElementById('run-campaign-btn');

  btn.disabled = true;
  btn.textContent = 'Running...';
  resultEl.className = 'alert alert-info';
  resultEl.textContent = 'Running campaign...';

  try {
    const payload = { year, dryRun };
    if (limitRaw) payload.limit = Number(limitRaw);
    const data = await adminFetch('/api/admin/campaign/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (data.skipped) {
      resultEl.className = 'alert alert-info';
      resultEl.textContent = `Skipped: ${data.reason}`;
    } else {
      resultEl.className = data.failed > 0 ? 'alert alert-error' : 'alert alert-success';
      resultEl.textContent =
        `Done (${data.dryRun ? 'dry-run' : 'live'}) — Eligible: ${data.eligible}, Sent: ${data.sent}, Failed: ${data.failed}, Already sent: ${data.alreadySent}`;
    }
    await Promise.all([loadStatus(), loadOutbox()]);
  } catch (err) {
    resultEl.className = 'alert alert-error';
    resultEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Campaign Now';
  }
});

document.querySelectorAll('.tab-btn').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    activeFilter = tab.dataset.filter;
    renderSubscribers();
  });
});

document.getElementById('subscriber-search').addEventListener('input', renderSubscribers);

// Auto-restore session if token already saved
if (getToken()) {
  refreshAll()
    .then(() => showDashboard())
    .catch(() => {});
} else {
  showLogin();
}
