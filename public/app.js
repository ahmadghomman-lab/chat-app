'use strict';
/* Chat App frontend — plain JS, short polling. */
let token = localStorage.getItem('chat_token') || '';
let me = null;
let currentConv = null;
let lastMsgId = '';
let pollTimer = null;
let listTimer = null;
let authMode = 'login'; // or 'signup'
let peopleMode = 'chat'; // or 'group'
let groupSelection = new Set();

const $ = id => document.getElementById(id);

async function api(pathName, method, body) {
  const r = await fetch(pathName, {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Kuch ghalat ho gaya');
  return data;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function initials(name) { return (name || '?').trim().charAt(0).toUpperCase(); }
function fmtTime(ts) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/* ---------------- auth ---------------- */
function setAuthMode(mode) {
  authMode = mode;
  $('tabLogin').classList.toggle('active', mode === 'login');
  $('tabSignup').classList.toggle('active', mode === 'signup');
  $('authName').style.display = mode === 'signup' ? '' : 'none';
  $('authSubmit').textContent = mode === 'signup' ? 'Account Banao' : 'Login';
  $('authPassword').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  $('authError').textContent = '';
}
$('tabLogin').onclick = () => setAuthMode('login');
$('tabSignup').onclick = () => setAuthMode('signup');

$('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('authError').textContent = '';
  const username = $('authUsername').value.trim();
  const password = $('authPassword').value;
  try {
    let data;
    if (authMode === 'signup') {
      data = await api('/api/signup', 'POST', { name: $('authName').value.trim(), username, password });
    } else {
      data = await api('/api/login', 'POST', { username, password });
    }
    token = data.token;
    localStorage.setItem('chat_token', token);
    me = data.user;
    enterApp();
  } catch (err) {
    $('authError').textContent = err.message;
  }
});
$('logoutBtn').onclick = async () => {
  try { await api('/api/logout', 'POST', {}); } catch (e) {}
  token = ''; me = null; currentConv = null;
  localStorage.removeItem('chat_token');
  clearInterval(pollTimer); clearInterval(listTimer);
  $('appView').style.display = 'none';
  $('authView').style.display = '';
};

async function tryRestore() {
  if (!token) return;
  try {
    const data = await api('/api/me');
    me = data.user;
    enterApp();
  } catch (e) {
    token = ''; localStorage.removeItem('chat_token');
  }
}

/* ---------------- app ---------------- */
function enterApp() {
  $('authView').style.display = 'none';
  $('appView').style.display = '';
  $('meLine').textContent = `${me.name} (@${me.username})`;
  loadChatList();
  clearInterval(listTimer);
  listTimer = setInterval(loadChatList, 5000);
}

async function loadChatList() {
  try {
    const data = await api('/api/conversations');
    const list = $('chatList');
    list.innerHTML = '';
    for (const c of data.conversations) {
      const item = document.createElement('div');
      item.className = 'chat-item';
      const isAi = c.type === 'ai';
      const avClass = isAi ? 'avatar ai' : (c.type === 'group' ? 'avatar group' : 'avatar');
      const avText = isAi ? '🤖' : (c.type === 'group' ? '👥' : initials(c.title));
      const last = c.lastMessage ? `${esc(c.lastMessage.senderName)}: ${esc(c.lastMessage.text)}` : 'Abhi koi message nahi';
      const badges = (isAi ? '<span class="pin-badge">AI</span>' : '') + (c.gameActive ? '<span class="game-badge">🎮 Game</span>' : '') + (c.aiTyping ? '<span class="game-badge" style="background:#6c3fd4">typing…</span>' : '');
      item.innerHTML = `<div class="${avClass}">${avText}</div>
        <div class="chat-item-main">
          <div class="chat-item-top"><span class="chat-item-name">${esc(c.title)}${badges}</span><span class="chat-item-time">${c.lastAt ? fmtTime(c.lastAt) : ''}</span></div>
          <div class="chat-item-last">${last}</div>
        </div>`;
      item.onclick = () => openChat(c);
      list.appendChild(item);
    }
  } catch (e) { /* ignore poll errors */ }
}

function openChat(conv) {
  currentConv = conv;
  lastMsgId = '';
  $('chatTitle').textContent = conv.title;
  $('chatSubtitle').textContent = conv.type === 'group'
    ? conv.members.map(m => m.name).join(', ')
    : (conv.type === 'ai' ? 'AI participant — kuch bhi poochho' : 'Online');
  $('messages').innerHTML = '';
  $('listPanel').style.display = window.innerWidth >= 760 ? '' : 'none';
  $('chatPanel').style.display = '';
  loadMessages(true);
  clearInterval(pollTimer);
  pollTimer = setInterval(() => loadMessages(false), 2000);
}
$('backBtn').onclick = () => {
  currentConv = null;
  clearInterval(pollTimer);
  $('chatPanel').style.display = 'none';
  $('listPanel').style.display = '';
  loadChatList();
};

async function loadMessages(full) {
  if (!currentConv) return;
  try {
    const data = await api(`/api/conversations/${currentConv.id}/messages${full ? '' : '?after=' + encodeURIComponent(lastMsgId)}`);
    const box = $('messages');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    for (const m of data.messages) {
      appendMessage(m);
      lastMsgId = m.id;
    }
    $('typingLine').style.display = data.aiTyping ? '' : 'none';
    if (full || nearBottom) box.scrollTop = box.scrollHeight;
  } catch (e) { /* ignore */ }
}
function appendMessage(m) {
  const box = $('messages');
  const row = document.createElement('div');
  const mine = me && m.senderId === me.id;
  const isAi = m.senderId === 'ai';
  row.className = 'msg-row ' + (mine ? 'mine' : 'theirs') + (isAi ? ' ai-msg' : '');
  const showSender = currentConv && (currentConv.type === 'group' || isAi) && !mine;
  row.innerHTML = `${showSender ? `<div class="msg-sender">${esc(m.senderName)}${isAi ? ' 🤖' : ''}</div>` : ''}
    <div class="bubble">${esc(m.text)}</div>
    <div class="msg-time">${fmtTime(m.ts)}</div>`;
  box.appendChild(row);
}

$('sendForm').addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('msgInput');
  const text = input.value.trim();
  if (!text || !currentConv) return;
  input.value = '';
  try {
    const data = await api(`/api/conversations/${currentConv.id}/messages`, 'POST', { text });
    appendMessage(data.message);
    lastMsgId = data.message.id;
    const box = $('messages');
    box.scrollTop = box.scrollHeight;
    setTimeout(() => loadMessages(false), 1200);
  } catch (err) { alert(err.message); }
});

/* ---------------- people modal (contacts / new chat / group) ---------------- */
function openPeople(mode) {
  peopleMode = mode;
  groupSelection = new Set();
  $('peopleTitle').textContent = mode === 'group' ? 'Group Banao — log select karo' : 'Nayi Chat — banda select karo';
  $('groupNameRow').style.display = mode === 'group' ? '' : 'none';
  $('peopleModal').style.display = '';
  $('peopleSearch').value = '';
  loadPeople('');
}
$('newChatBtn').onclick = () => openPeople('chat');
$('newGroupBtn').onclick = () => openPeople('group');
$('peopleClose').onclick = () => { $('peopleModal').style.display = 'none'; };
$('peopleSearch').addEventListener('input', () => loadPeople($('peopleSearch').value.trim()));

async function loadPeople(q) {
  try {
    const [search, contacts] = await Promise.all([
      api('/api/search?q=' + encodeURIComponent(q)),
      api('/api/contacts')
    ]);
    const contactIds = new Set(contacts.contacts.map(c => c.id));
    const list = $('peopleList');
    list.innerHTML = '';
    if (!search.users.length) {
      list.innerHTML = '<div class="empty-note">Koi user nahi mila.<br>Dusre bande ko pehle is app par sign up karna hoga, phir uska username search karo.</div>';
      return;
    }
    for (const u of search.users) {
      const row = document.createElement('div');
      row.className = 'person';
      const isContact = contactIds.has(u.id);
      let actionBtn;
      if (peopleMode === 'group') {
        const sel = groupSelection.has(u.username);
        actionBtn = `<button class="small-btn ${sel ? '' : 'ghost'}" data-act="pick">${sel ? '✓ Selected' : 'Select'}</button>`;
      } else {
        actionBtn = `${isContact ? '' : `<button class="small-btn" data-act="add">➕ Add</button>`}<button class="small-btn" data-act="chat">Chat</button>`;
      }
      row.innerHTML = `<div class="avatar">${initials(u.name)}</div>
        <div class="p-main"><div class="p-name">${esc(u.name)}</div><div class="p-user">@${esc(u.username)}${isContact ? ' · contact' : ''}</div></div>
        ${actionBtn}`;
      row.querySelectorAll('button').forEach(btn => {
        btn.onclick = async () => {
          const act = btn.dataset.act;
          try {
            if (act === 'add') {
              await api('/api/contacts', 'POST', { username: u.username });
              loadPeople($('peopleSearch').value.trim());
            } else if (act === 'chat') {
              if (!isContact) { try { await api('/api/contacts', 'POST', { username: u.username }); } catch (e) {} }
              const data = await api('/api/conversations/dm', 'POST', { username: u.username });
              $('peopleModal').style.display = 'none';
              await loadChatList();
              openChat(data.conversation);
            } else if (act === 'pick') {
              if (groupSelection.has(u.username)) groupSelection.delete(u.username); else groupSelection.add(u.username);
              loadPeople($('peopleSearch').value.trim());
            }
          } catch (err) { alert(err.message); }
        };
      });
      list.appendChild(row);
    }
  } catch (e) { /* ignore */ }
}

$('createGroupBtn').onclick = async () => {
  if (!groupSelection.size) { alert('Kam az kam 1 banda select karo.'); return; }
  try {
    const data = await api('/api/conversations/group', 'POST', {
      name: $('groupName').value.trim(),
      members: [...groupSelection],
      includeAI: $('includeAI').checked
    });
    $('peopleModal').style.display = 'none';
    await loadChatList();
    openChat(data.conversation);
  } catch (err) { alert(err.message); }
};

setAuthMode('login');
tryRestore();
