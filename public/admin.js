const TOKEN_KEY = 'celebration_admin_token';

let allSubscribers = [];
let activeFilter = 'all';
let currentYear = new Date().getFullYear();
let activeTemplateField = null;
let previewDebounceTimer = null;
let previewMode = 'html';

const TEMPLATE_FIELD_IDS = {
  subject: 'tpl-subject',
  headline: 'tpl-headline',
  subtitle: 'tpl-subtitle',
  greeting: 'tpl-greeting',
  body: 'tpl-body',
  closing: 'tpl-closing',
  signOff: 'tpl-signoff',
};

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
    cell.colSpan = 6;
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

    const actionsTd = document.createElement('td');
    actionsTd.style.whiteSpace = 'nowrap';
    if (sub.status !== 'unsubscribed') {
      const unsubBtn = document.createElement('button');
      unsubBtn.type = 'button';
      unsubBtn.className = 'btn btn-secondary btn-sm';
      unsubBtn.style.marginRight = '6px';
      unsubBtn.textContent = 'Unsubscribe';
      unsubBtn.addEventListener('click', async () => {
        await adminFetch(`/api/admin/subscribers/${encodeURIComponent(sub.id)}/unsubscribe`, { method: 'POST' });
        await Promise.all([loadStatus(), loadSubscribers()]);
      });
      actionsTd.appendChild(unsubBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-secondary btn-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      await adminFetch(`/api/admin/subscribers/${encodeURIComponent(sub.id)}`, { method: 'DELETE' });
      await Promise.all([loadStatus(), loadSubscribers()]);
    });
    actionsTd.appendChild(delBtn);

    row.append(emailTd, nameTd, statusTd, sourceTd, updatedTd, actionsTd);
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

function readTemplateForm() {
  const draft = {};
  for (const [key, id] of Object.entries(TEMPLATE_FIELD_IDS)) {
    draft[key] = document.getElementById(id).value;
  }
  return draft;
}

function populateTemplateForm(template, isCustom) {
  for (const [key, id] of Object.entries(TEMPLATE_FIELD_IDS)) {
    document.getElementById(id).value = template[key] ?? '';
  }
  const badge = document.getElementById('template-source-badge');
  badge.textContent = isCustom ? 'Custom Saved' : 'Default';
  badge.className = isCustom ? 'badge badge-gold' : 'badge badge-muted';
}

function showTemplateStatus(type, message) {
  const el = document.getElementById('template-status');
  el.className = `alert alert-${type}`;
  el.textContent = message;
}

async function loadTemplate() {
  const data = await adminFetch('/api/admin/template');
  populateTemplateForm(data.template, data.isCustom);
}

async function loadPreview(draftTemplate = null) {
  const name = document.getElementById('preview-name').value.trim() || 'Alex';
  const year = Number(document.getElementById('campaign-year').value || currentYear);
  const template = draftTemplate || readTemplateForm();

  const data = await adminFetch('/api/admin/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, year, template }),
  });
  document.getElementById('preview-subject').textContent = data.subject;
  document.getElementById('preview-frame').srcdoc = data.html;
  document.getElementById('preview-text-pane').textContent = data.text;
}

function scheduleLivePreview() {
  clearTimeout(previewDebounceTimer);
  previewDebounceTimer = setTimeout(() => {
    loadPreview(readTemplateForm()).catch(console.error);
  }, 200);
}

function setPreviewMode(mode) {
  previewMode = mode;
  document.getElementById('preview-tab-html').classList.toggle('active', mode === 'html');
  document.getElementById('preview-tab-text').classList.toggle('active', mode === 'text');
  document.getElementById('preview-frame').classList.toggle('hidden', mode !== 'html');
  document.getElementById('preview-text-pane').classList.toggle('hidden', mode !== 'text');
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

async function loadDeliveries() {
  const year = Number(document.getElementById('campaign-year').value || currentYear);
  const data = await adminFetch(`/api/admin/deliveries?year=${encodeURIComponent(year)}`);
  const list = data.deliveries || [];
  document.getElementById('deliveries-count-badge').textContent =
    `${list.length} record${list.length === 1 ? '' : 's'}`;

  const tbody = document.getElementById('deliveries-tbody');
  tbody.textContent = '';

  if (list.length === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'empty-state';
    cell.textContent = `No deliveries recorded for ${data.year} yet.`;
    row.appendChild(cell);
    tbody.appendChild(row);
    return;
  }

  for (const item of list) {
    const row = document.createElement('tr');
    const emailTd = document.createElement('td');
    emailTd.textContent = item.email;
    emailTd.style.fontWeight = '600';

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${item.status === 'sent' ? 'badge-success' : 'badge-danger'}`;
    badge.textContent = item.status;
    statusTd.appendChild(badge);

    const providerTd = document.createElement('td');
    providerTd.textContent = item.provider || '—';

    const attemptsTd = document.createElement('td');
    attemptsTd.textContent = String(item.attempts || 1);

    const timeTd = document.createElement('td');
    timeTd.textContent = formatDate(item.sentAt || item.updatedAt);

    row.append(emailTd, statusTd, providerTd, attemptsTd, timeTd);
    tbody.appendChild(row);
  }
}

async function loadReadiness() {
  const data = await adminFetch('/api/admin/readiness');
  const badge = document.getElementById('readiness-badge');
  badge.textContent = data.ready ? 'Ready for Production' : 'Action Needed';
  badge.className = `badge ${data.ready ? 'badge-success' : 'badge-warning'}`;

  const list = document.getElementById('readiness-list');
  list.textContent = '';
  for (const check of data.checks || []) {
    const item = document.createElement('div');
    item.style.padding = '10px 12px';
    item.style.borderRadius = '8px';
    item.style.border = '1px solid var(--border)';
    item.style.background = check.ok ? 'var(--success-soft)' : 'var(--warning-soft)';
    item.style.color = check.ok ? 'var(--success)' : 'var(--warning)';
    item.style.fontSize = '13px';
    item.style.fontWeight = '600';
    item.textContent = `${check.ok ? '✓' : '!'} ${check.label}`;
    list.appendChild(item);
  }
}

async function refreshAll() {
  await Promise.all([loadStatus(), loadSubscribers(), loadTemplate(), loadOutbox(), loadDeliveries(), loadReadiness()]);
  await loadPreview(readTemplateForm());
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

// Template editor event wiring
for (const id of Object.values(TEMPLATE_FIELD_IDS)) {
  const el = document.getElementById(id);
  el.addEventListener('focus', () => {
    activeTemplateField = el;
  });
  el.addEventListener('input', scheduleLivePreview);
}

document.getElementById('preview-name').addEventListener('input', scheduleLivePreview);
document.getElementById('campaign-year').addEventListener('change', scheduleLivePreview);
document.getElementById('preview-tab-html').addEventListener('click', () => setPreviewMode('html'));
document.getElementById('preview-tab-text').addEventListener('click', () => setPreviewMode('text'));

document.querySelectorAll('.placeholder-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const token = chip.dataset.token;
    const target = activeTemplateField || document.getElementById('tpl-body');
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = target.value.slice(0, start) + token + target.value.slice(end);
    target.focus();
    const nextPos = start + token.length;
    target.setSelectionRange(nextPos, nextPos);
    scheduleLivePreview();
  });
});

document.getElementById('template-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const btn = document.getElementById('save-template-btn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const data = await adminFetch('/api/admin/template', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(readTemplateForm()),
    });
    populateTemplateForm(data.template, data.isCustom);
    await loadPreview(data.template);
    showTemplateStatus('success', 'Custom template saved. Future December 25 emails and previews will use it.');
  } catch (err) {
    showTemplateStatus('error', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Template';
  }
});

document.getElementById('reset-template-btn').addEventListener('click', async () => {
  const btn = document.getElementById('reset-template-btn');
  btn.disabled = true;
  try {
    const data = await adminFetch('/api/admin/template', { method: 'DELETE' });
    populateTemplateForm(data.template, data.isCustom);
    await loadPreview(data.template);
    showTemplateStatus('info', 'Template reset to the default greeting.');
  } catch (err) {
    showTemplateStatus('error', err.message);
  } finally {
    btn.disabled = false;
  }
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
    await Promise.all([loadStatus(), loadOutbox(), loadDeliveries()]);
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

document.getElementById('export-csv-btn').addEventListener('click', async () => {
  const res = await fetch('/api/admin/subscribers/export', {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) return;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'subscribers.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

document.getElementById('test-email-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = document.getElementById('test-email-to').value.trim();
  const name = document.getElementById('test-email-name').value.trim();
  const year = Number(document.getElementById('campaign-year').value || currentYear);
  const resultEl = document.getElementById('test-email-result');
  const btn = document.getElementById('send-test-btn');

  btn.disabled = true;
  btn.textContent = 'Sending...';
  resultEl.className = 'alert alert-info';
  resultEl.textContent = 'Checking email and sending test...';

  try {
    const data = await adminFetch('/api/admin/email/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, action: 'send-test', year, checkMx: false }),
    });
    resultEl.className = 'alert alert-success';
    resultEl.textContent = `Test email sent to ${data.check.email} (provider: ${data.mailResult.provider}).`;
    await loadOutbox();
  } catch (err) {
    resultEl.className = 'alert alert-error';
    resultEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send Test Email';
  }
});

// Auto-restore session if token already saved
if (getToken()) {
  refreshAll()
    .then(() => showDashboard())
    .catch(() => {});
} else {
  showLogin();
}
