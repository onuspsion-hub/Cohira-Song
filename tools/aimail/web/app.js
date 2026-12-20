/**
 * AIMail — four-pane email client UI.
 *
 * Talks to the same JSON-RPC action layer the AI uses, and listens on the
 * WebSocket for push events (new mail, pending sends, sync progress). Message
 * HTML is sanitized server-side (get_message with sanitize=true) before it is
 * injected here.
 */

// ── state ────────────────────────────────────────────────────────────────────
const state = {
  accounts: [],
  accountId: null,
  folders: [],
  folder: null,
  messages: [],
  selectedUid: null,
  selectedMessage: null,
  pending: null,          // {confirmation_id, preview}
  composeDraftId: null,
  loadImages: false,
};

// ── element refs ──────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const els = {
  connStatus: $('conn-status'),
  accountList: $('account-list'),
  folderList: $('folder-list'),
  messageList: $('message-list'),
  messageListTitle: $('message-list-title'),
  searchInput: $('search-input'),
  viewEmpty: $('view-empty'),
  messageView: $('message-view'),
  msgSubject: $('msg-subject'),
  msgFrom: $('msg-from'),
  msgDate: $('msg-date'),
  msgBody: $('msg-body'),
  chkImages: $('chk-images'),
  composeView: $('compose-view'),
  composeTo: $('compose-to'),
  composeCc: $('compose-cc'),
  composeSubject: $('compose-subject'),
  composeBody: $('compose-body'),
  confirmBanner: $('confirm-banner'),
  confirmPreview: $('confirm-preview'),
  accountModal: $('account-modal'),
  accountError: $('account-error'),
  toast: $('toast'),
};

// ── JSON-RPC ──────────────────────────────────────────────────────────────────
async function rpc(method, params = {}) {
  const res = await fetch('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.result;
}

/** Call an AIMail action; throws if the action returned a structured error. */
async function action(name, params = {}) {
  const result = await rpc('aimail.execute', { action: name, params });
  if (result && result.error) throw new Error(result.error);
  return result;
}

// ── helpers ────────────────────────────────────────────────────────────────────
function toast(msg, ms = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

function fmtDate(epoch) {
  if (!epoch) return '';
  const d = new Date(epoch * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function addrText(list) {
  if (!list) return '';
  return list.map((a) => (typeof a === 'string' ? a : (a.name || a.email))).join(', ');
}

function splitAddrs(value) {
  return (value || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// ── rendering ──────────────────────────────────────────────────────────────────
function renderAccounts() {
  els.accountList.innerHTML = '';
  if (!state.accounts.length) {
    const li = document.createElement('li');
    li.className = 'sub';
    li.textContent = 'No accounts — click ＋ Account';
    els.accountList.appendChild(li);
    return;
  }
  for (const acct of state.accounts) {
    const li = document.createElement('li');
    li.className = acct.id === state.accountId ? 'active' : '';
    li.innerHTML = `<span class="msg-from">${escapeHtml(acct.name)}</span>
      <span class="sub">${escapeHtml(acct.email)}</span>`;
    li.onclick = () => selectAccount(acct.id);
    els.accountList.appendChild(li);
  }
}

function renderFolders() {
  els.folderList.innerHTML = '';
  for (const f of state.folders) {
    const li = document.createElement('li');
    li.className = f.name === state.folder ? 'active' : '';
    const unread = f.unread_count ? `<span class="badge">${f.unread_count}</span>` : '';
    li.innerHTML = `${unread}${escapeHtml(f.name)}`;
    li.onclick = () => selectFolder(f.name);
    els.folderList.appendChild(li);
  }
}

function renderMessages() {
  els.messageList.innerHTML = '';
  els.messageListTitle.textContent = state.folder || 'Messages';
  if (!state.messages.length) {
    const li = document.createElement('li');
    li.className = 'sub';
    li.textContent = 'No messages';
    els.messageList.appendChild(li);
    return;
  }
  for (const m of state.messages) {
    const li = document.createElement('li');
    if (!m.seen) li.classList.add('unread');
    if (m.uid === state.selectedUid) li.classList.add('active');
    li.innerHTML = `
      <span class="msg-from">${escapeHtml(m.from_name || m.from_addr || '(unknown)')}</span>
      <span class="msg-date">${fmtDate(m.date_utc)}</span>
      <span class="msg-subject">${escapeHtml(m.subject || '(no subject)')}</span>`;
    li.onclick = () => openMessage(m.uid);
    els.messageList.appendChild(li);
  }
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ── data loading ───────────────────────────────────────────────────────────────
async function loadAccounts() {
  const res = await action('list_accounts');
  state.accounts = res.accounts || [];
  if (!state.accountId && state.accounts.length) {
    state.accountId = state.accounts[0].id;
  }
  renderAccounts();
}

async function selectAccount(accountId) {
  state.accountId = accountId;
  state.folder = null;
  state.messages = [];
  state.selectedUid = null;
  renderAccounts();
  await loadFolders();
  if (state.folders.length) {
    await selectFolder(state.folders[0].name);
  }
}

async function loadFolders() {
  if (!state.accountId) return;
  const res = await action('list_folders', { account_id: state.accountId });
  state.folders = res.folders || [];
  renderFolders();
}

async function selectFolder(folder) {
  state.folder = folder;
  state.selectedUid = null;
  renderFolders();
  await loadMessages();
}

async function loadMessages() {
  if (!state.accountId || !state.folder) return;
  const res = await action('list_messages', {
    account_id: state.accountId, folder: state.folder, limit: 50,
  });
  state.messages = res.messages || [];
  renderMessages();
}

async function openMessage(uid) {
  state.selectedUid = uid;
  renderMessages();
  const res = await action('get_message', {
    account_id: state.accountId, folder: state.folder, uid,
    mark_seen: true, sanitize: true, allow_remote_images: state.loadImages,
  });
  state.selectedMessage = res.message;
  showMessage(res.message);
  // Reflect the read state locally.
  const m = state.messages.find((x) => x.uid === uid);
  if (m) { m.seen = 1; renderMessages(); }
}

function showMessage(msg) {
  els.viewEmpty.classList.add('hidden');
  els.composeView.classList.add('hidden');
  els.messageView.classList.remove('hidden');
  els.msgSubject.textContent = msg.subject || '(no subject)';
  els.msgFrom.textContent = `${msg.from_name || ''} <${msg.from_addr || ''}>`;
  els.msgDate.textContent = fmtDate(msg.date_utc);
  // body_html is already sanitized server-side.
  els.msgBody.innerHTML = msg.body_html || `<pre>${escapeHtml(msg.body_text || '')}</pre>`;
}

// ── compose ────────────────────────────────────────────────────────────────────
function openCompose(prefill = {}) {
  state.composeDraftId = null;
  els.viewEmpty.classList.add('hidden');
  els.messageView.classList.add('hidden');
  els.composeView.classList.remove('hidden');
  els.composeTo.value = prefill.to || '';
  els.composeCc.value = prefill.cc || '';
  els.composeSubject.value = prefill.subject || '';
  els.composeBody.value = prefill.body || '';
}

async function saveDraft() {
  if (!state.accountId) { toast('Add an account first'); return null; }
  const fields = {
    account_id: state.accountId,
    to: splitAddrs(els.composeTo.value),
    cc: splitAddrs(els.composeCc.value),
    subject: els.composeSubject.value,
    body_html: els.composeBody.value,
  };
  if (state.composeDraftId) {
    await action('update_draft', { draft_id: state.composeDraftId, ...fields });
    toast('Draft updated');
  } else {
    const res = await action('draft', fields);
    state.composeDraftId = res.draft_id;
    toast('Draft saved');
  }
  return state.composeDraftId;
}

async function requestSend() {
  const draftId = await saveDraft();
  if (!draftId) return;
  const res = await action('send', { draft_id: draftId });
  if (res.status === 'pending_confirmation') {
    toast('Send requested — confirm in the banner above');
  }
}

// ── pending-send confirmation ────────────────────────────────────────────────────
function showConfirm(pending) {
  state.pending = pending;
  els.confirmPreview.textContent = pending.preview || '';
  els.confirmBanner.classList.remove('hidden');
}

function hideConfirm() {
  state.pending = null;
  els.confirmBanner.classList.add('hidden');
}

async function confirmSend() {
  if (!state.pending) return;
  try {
    await action('confirm_send', { confirmation_id: state.pending.confirmation_id });
    toast('Sent');
  } catch (e) {
    toast(`Send failed: ${e.message}`);
  }
  hideConfirm();
}

async function cancelSend() {
  if (!state.pending) return;
  try {
    await action('cancel_send', { confirmation_id: state.pending.confirmation_id });
    toast('Send cancelled');
  } catch (e) {
    toast(e.message);
  }
  hideConfirm();
}

async function loadPending() {
  const res = await action('list_pending_sends');
  if (res.pending && res.pending.length) showConfirm(res.pending[0]);
}

// ── account modal ────────────────────────────────────────────────────────────────
function openAccountModal() {
  els.accountError.classList.add('hidden');
  els.accountModal.classList.remove('hidden');
}
function closeAccountModal() { els.accountModal.classList.add('hidden'); }

async function saveAccount() {
  const payload = {
    name: $('acct-name').value.trim(),
    email: $('acct-email').value.trim(),
    display_name: $('acct-display').value.trim() || null,
    imap_host: $('acct-imap-host').value.trim(),
    imap_port: parseInt($('acct-imap-port').value, 10) || 993,
    smtp_host: $('acct-smtp-host').value.trim(),
    smtp_port: parseInt($('acct-smtp-port').value, 10) || 587,
    username: $('acct-username').value.trim(),
    password: $('acct-password').value,
    notify_ai: $('acct-notify-ai').checked,
  };
  try {
    await action('add_account', payload);
    closeAccountModal();
    toast('Account added');
    await loadAccounts();
    if (state.accountId) await selectAccount(state.accountId);
  } catch (e) {
    els.accountError.textContent = e.message;
    els.accountError.classList.remove('hidden');
  }
}

// ── WebSocket push ────────────────────────────────────────────────────────────────
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => { els.connStatus.textContent = 'connected'; els.connStatus.className = 'status ok'; };
  ws.onclose = () => {
    els.connStatus.textContent = 'reconnecting…';
    els.connStatus.className = 'status err';
    setTimeout(connectWs, 2000);
  };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    handlePush(msg.method, msg.params || {});
  };
}

function handlePush(method, params) {
  switch (method) {
    case 'aimail.new_message':
      if (params.account_id === state.accountId) loadMessages();
      break;
    case 'aimail.send_pending':
      showConfirm(params);
      break;
    case 'aimail.sent':
      toast('Message sent');
      hideConfirm();
      break;
    case 'aimail.send_cancelled':
      hideConfirm();
      break;
    case 'aimail.send_failed':
      toast(`Send failed: ${params.error || ''}`);
      hideConfirm();
      break;
    case 'aimail.sync_progress':
      if (params.account_id === state.accountId) loadMessages();
      break;
    case 'aimail.state_changed':
      if (params.reason === 'draft_created' || params.reason === 'draft_updated') break;
      break;
    default:
      break;
  }
}

// ── wiring ────────────────────────────────────────────────────────────────────────
function wire() {
  $('btn-compose').onclick = () => openCompose();
  $('btn-sync').onclick = async () => {
    if (!state.accountId) { toast('Add an account first'); return; }
    try {
      await action('sync', { account_id: state.accountId, folder: state.folder || 'INBOX' });
      await loadFolders();
      await loadMessages();
      toast('Synced');
    } catch (e) { toast(`Sync failed: ${e.message}`); }
  };
  $('btn-add-account').onclick = openAccountModal;
  $('btn-close-account').onclick = closeAccountModal;
  $('btn-save-account').onclick = saveAccount;

  $('btn-confirm-send').onclick = confirmSend;
  $('btn-cancel-send').onclick = cancelSend;

  $('btn-save-draft').onclick = () => saveDraft().catch((e) => toast(e.message));
  $('btn-send-draft').onclick = () => requestSend().catch((e) => toast(e.message));
  $('btn-discard-draft').onclick = async () => {
    if (state.composeDraftId) {
      try { await action('delete_draft', { draft_id: state.composeDraftId }); } catch (_) {}
    }
    state.composeDraftId = null;
    els.composeView.classList.add('hidden');
    els.viewEmpty.classList.remove('hidden');
  };

  $('btn-reply').onclick = () => {
    const m = state.selectedMessage;
    if (!m) return;
    openCompose({
      to: m.from_addr || '',
      subject: /^re:/i.test(m.subject || '') ? m.subject : `Re: ${m.subject || ''}`,
      body: `\n\n<blockquote>${escapeHtml(m.body_text || '').slice(0, 500)}</blockquote>`,
    });
  };
  $('btn-archive').onclick = async () => {
    if (!state.selectedMessage) return;
    try {
      await action('archive', { account_id: state.accountId, folder: state.folder, uid: state.selectedUid });
      await loadMessages();
      els.messageView.classList.add('hidden');
      els.viewEmpty.classList.remove('hidden');
    } catch (e) { toast(e.message); }
  };
  $('btn-delete').onclick = async () => {
    if (!state.selectedMessage) return;
    try {
      await action('delete', { account_id: state.accountId, folder: state.folder, uid: state.selectedUid });
      await loadMessages();
      els.messageView.classList.add('hidden');
      els.viewEmpty.classList.remove('hidden');
    } catch (e) { toast(e.message); }
  };

  els.chkImages.onchange = () => {
    state.loadImages = els.chkImages.checked;
    if (state.selectedUid) openMessage(state.selectedUid);
  };

  els.searchInput.onkeydown = async (e) => {
    if (e.key !== 'Enter') return;
    const q = els.searchInput.value.trim();
    if (!q) { await loadMessages(); return; }
    try {
      const res = await action('search', { account_id: state.accountId, query: q, limit: 50 });
      state.messages = res.messages || [];
      renderMessages();
    } catch (err) { toast(err.message); }
  };
}

// ── boot ────────────────────────────────────────────────────────────────────────────
async function boot() {
  wire();
  connectWs();
  try {
    await rpc('rpc.ping');
    await loadAccounts();
    if (state.accountId) await selectAccount(state.accountId);
    await loadPending();
  } catch (e) {
    els.connStatus.textContent = 'error';
    els.connStatus.className = 'status err';
    toast(`Startup error: ${e.message}`);
  }
}

boot();

