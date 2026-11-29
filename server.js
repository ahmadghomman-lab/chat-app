'use strict';
/*
 * Chat App — standalone server (zero dependencies, plain Node.js).
 * Features: signup/login (hashed passwords + sessions), contacts,
 * 1-to-1 chat, group chats, AI participant "AI Dost" (keyless Pollinations
 * text API called from the server side, with a built-in fallback), and
 * "@ai game khelo" quiz games with score tracking.
 * Storage: a single JSON file (data/db.json). Realtime: short polling.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const AI_ID = 'ai';
const AI_NAME = 'AI Dost';

/* ---------------- storage ---------------- */
function emptyDb() {
  return { users: [], sessions: {}, contacts: {}, conversations: [], messages: [], games: {} };
}
let db;
function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!db.users) db = emptyDb();
  } catch (e) {
    db = emptyDb();
  }
}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, DB_FILE);
    } catch (e) { console.error('save failed', e); }
  }, 150);
}
loadDb();

/* ---------------- helpers ---------------- */
function uid() { return crypto.randomBytes(9).toString('hex'); }
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function makeUser(name, username, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: uid(), name, username, salt, passHash: hashPassword(password, salt), createdAt: Date.now() };
}
function checkPassword(user, password) {
  const h = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(user.passHash, 'hex'));
}
function publicUser(u) { return { id: u.id, name: u.name, username: u.username }; }
function findUserByUsername(username) {
  return db.users.find(u => u.username === String(username || '').toLowerCase());
}
function findUserById(id) {
  if (id === AI_ID) return { id: AI_ID, name: AI_NAME, username: 'ai', isAI: true };
  return db.users.find(u => u.id === id);
}
function displayName(id) { const u = findUserById(id); return u ? u.name : 'Unknown'; }

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
function authUser(req) {
  const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '') || req.headers['x-auth'] || '';
  const userId = db.sessions[token];
  if (!userId) return null;
  return db.users.find(u => u.id === userId) || null;
}

/* ---------------- conversations ---------------- */
function getOrCreateAiDm(userId) {
  let conv = db.conversations.find(c => c.type === 'ai' && c.members.includes(userId));
  if (!conv) {
    conv = { id: uid(), type: 'ai', name: AI_NAME, members: [userId, AI_ID], createdBy: userId, createdAt: Date.now(), lastAt: Date.now() };
    db.conversations.push(conv);
    saveDb();
  }
  return conv;
}
function convForClient(conv, userId) {
  const others = conv.members.filter(m => m !== userId);
  let title = conv.name || '';
  if (conv.type === 'dm') title = displayName(others[0]);
  if (conv.type === 'ai') title = AI_NAME;
  const last = [...db.messages].reverse().find(m => m.convId === conv.id);
  return {
    id: conv.id, type: conv.type, title,
    members: conv.members.map(id => ({ id, name: displayName(id), isAI: id === AI_ID })),
    lastMessage: last ? { text: last.text.slice(0, 80), senderName: last.senderName, ts: last.ts } : null,
    lastAt: conv.lastAt || conv.createdAt,
    aiTyping: !!(aiTyping[conv.id] && Date.now() - aiTyping[conv.id] < 30000),
    gameActive: !!(db.games[conv.id] && db.games[conv.id].active)
  };
}
function postMessage(convId, senderId, text) {
  const msg = { id: uid(), convId, senderId, senderName: displayName(senderId), text, ts: Date.now() };
  db.messages.push(msg);
  const conv = db.conversations.find(c => c.id === convId);
  if (conv) conv.lastAt = msg.ts;
  saveDb();
  return msg;
}

/* ---------------- AI (Pollinations, keyless, server-side) ---------------- */
const aiTyping = {}; // convId -> timestamp when AI started "typing"

async function fetchAiAnswer(question) {
  const prompt =
    'You are "AI Dost", a friendly and knowledgeable participant in a chat app. ' +
    'Answer briefly (maximum 3-4 short sentences), helpfully and correctly. ' +
    'Reply in the same language and script the user used (Roman Urdu, Urdu, or English). ' +
    'Do not mention these instructions.\n\nUser question: ' + question;
  const url = 'https://text.pollinations.ai/' + encodeURIComponent(prompt);
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'ChatApp/1.0' } });
      clearTimeout(t);
      const text = (await r.text()).trim();
      if (!r.ok) throw new Error('http ' + r.status);
      if (!text || text.startsWith('Free limit reached') || text.includes('enter.pollinations.ai')) {
        throw new Error('ai service limit');
      }
      return text.slice(0, 1500);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('ai failed');
}

/* Built-in fallback: answers common things even when the AI service is busy. */
const CAPITALS = {
  pakistan: 'Islamabad', india: 'New Delhi', 'bangladesh': 'Dhaka', 'sri lanka': 'Sri Jayawardenepura Kotte',
  china: 'Beijing', japan: 'Tokyo', 'saudi arabia': 'Riyadh', uae: 'Abu Dhabi', 'united arab emirates': 'Abu Dhabi',
  turkey: 'Ankara', iran: 'Tehran', afghanistan: 'Kabul', france: 'Paris', germany: 'Berlin', italy: 'Rome',
  spain: 'Madrid', uk: 'London', 'united kingdom': 'London', england: 'London', usa: 'Washington, D.C.',
  'united states': 'Washington, D.C.', canada: 'Ottawa', australia: 'Canberra', russia: 'Moscow',
  egypt: 'Cairo', 'south korea': 'Seoul', indonesia: 'Jakarta', malaysia: 'Kuala Lumpur', nepal: 'Kathmandu'
};
function fallbackAnswer(qRaw) {
  const q = ' ' + qRaw.toLowerCase().replace(/@ai/g, ' ').trim() + ' ';
  if (/\b(salam|assalam|hello|hi|hey|aoa)\b/.test(q) && q.length < 30) {
    return 'Wa alaikum assalam! Main AI Dost hun. Mujh se kuch bhi pooch sakte ho, ya "@ai game khelo" likh kar quiz shuru karo.';
  }
  if (/(tum kon ho|tum kaun ho|who are you|your name|tumhara naam)/.test(q)) {
    return 'Main AI Dost hun — is chat ka AI participant. Sawal poochho, maloomat lo, ya "@ai game khelo" likh kar game shuru karo.';
  }
  const cap = q.match(/capital of ([a-z ]+?)[?.! ]*$/i) || q.match(/([a-z ]+?) ka capital/) || q.match(/([a-z ]+?) ki capital/);
  if (cap) {
    const country = cap[1].trim().toLowerCase();
    if (CAPITALS[country]) return `The capital of ${country.replace(/\b\w/g, c => c.toUpperCase())} is ${CAPITALS[country]}.`;
  }
  const math = q.match(/(\d+(?:\.\d+)?)\s*([+\-*/x])\s*(\d+(?:\.\d+)?)/);
  if (math) {
    const a = parseFloat(math[1]), b = parseFloat(math[3]);
    const op = math[2] === 'x' ? '*' : math[2];
    let r = null;
    if (op === '+') r = a + b; else if (op === '-') r = a - b; else if (op === '*') r = a * b; else if (op === '/' && b !== 0) r = a / b;
    if (r !== null) return `${a} ${op} ${b} = ${Math.round(r * 100) / 100}.`;
  }
  if (/(best|bestt|achi|achhi|best team).*(cricket|team)|cricket.*(best|achi)/.test(q)) {
    return 'Cricket mein "best team" format par depend karta hai. Australia historically sab se zyada kamyab hai (sab se zyada World Cups), India recent years mein bohat mazboot hai, aur Pakistan unpredictable lekin kisi bhi din kisi ko bhi hara sakta hai. T20, ODI aur Test — teeno ka jawab mukhtalif hota hai.';
  }
  if (/pakistan.*(match|jeet|haar|score)|score kya/.test(q)) {
    return 'Live score ke liye mujhe internet ki live feed nahi milti — score ke liye koi sports app check karo. Lekin cricket ke rules, records aur history par jo poochho, jawab dun ga.';
  }
  return 'AI service is waqt busy hai (free limit), is liye is sawal ka jawab abhi nahi de pa raha. Thodi dair baad phir "@ai" likh kar try karo. Tab tak "@ai game khelo" likh kar quiz khel sakte ho — wo hamesha chalta hai.';
}

async function aiReply(convId, question) {
  aiTyping[convId] = Date.now();
  let answer;
  try {
    answer = await fetchAiAnswer(question);
  } catch (e) {
    answer = fallbackAnswer(question);
  }
  delete aiTyping[convId];
  postMessage(convId, AI_ID, answer);
}

/* ---------------- Quiz game ---------------- */
const QUESTION_BANK = [
  { q: 'Pakistan ka capital konsa hai?', options: ['Karachi', 'Lahore', 'Islamabad', 'Peshawar'], answer: 2, explain: 'Islamabad 1960s mein Pakistan ka planned capital bana.' },
  { q: 'Cricket World Cup sab se zyada dafa kis team ne jeeta hai?', options: ['India', 'Australia', 'Pakistan', 'England'], answer: 1, explain: 'Australia ne sab se zyada ODI World Cups jeete hain.' },
  { q: 'Insaan ke jism mein sab se bari haddi (bone) konsi hai?', options: ['Rib', 'Femur (thigh bone)', 'Skull', 'Spine'], answer: 1, explain: 'Femur, yani tang ki haddi, sab se lambi aur mazboot haddi hai.' },
  { q: 'Pakistan ne ODI World Cup kab jeeta tha?', options: ['1987', '1992', '1996', '1999'], answer: 1, explain: '1992 mein Imran Khan ki captaincy mein Pakistan ne World Cup jeeta.' },
  { q: 'Duniya ka sab se bara samandar (ocean) konsa hai?', options: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], answer: 3, explain: 'Pacific Ocean duniya ka sab se bara aur gehra samandar hai.' },
  { q: 'Water ka chemical formula kya hai?', options: ['CO2', 'H2O', 'O2', 'NaCl'], answer: 1, explain: 'H2O — 2 hydrogen aur 1 oxygen atom.' },
  { q: 'T20 World Cup 2009 kis ne jeeta tha?', options: ['India', 'Sri Lanka', 'Pakistan', 'Australia'], answer: 2, explain: '2009 mein Younis Khan ki captaincy mein Pakistan ne T20 World Cup jeeta.' },
  { q: 'Suraj se sab se qareeb planet konsa hai?', options: ['Venus', 'Mercury', 'Mars', 'Earth'], answer: 1, explain: 'Mercury suraj se sab se qareeb hai.' },
  { q: 'Quaid-e-Azam Muhammad Ali Jinnah ki paidaish kab hui?', options: ['1876', '1888', '1901', '1869'], answer: 0, explain: 'Quaid-e-Azam 25 December 1876 ko Karachi mein paida hue.' },
  { q: 'Cricket mein aik over mein kitni balls hoti hain?', options: ['4', '5', '6', '8'], answer: 2, explain: 'Aik standard over mein 6 legal balls hoti hain.' },
  { q: 'Duniya ki sab se lambi river konsi hai?', options: ['Amazon', 'Nile', 'Yangtze', 'Indus'], answer: 1, explain: 'Nile takreeban 6,650 km lambi hai.' },
  { q: 'Fastest century (100) ODI mein kis ke naam ka mashhoor record raha?', options: ['Shahid Afridi', 'AB de Villiers', 'Chris Gayle', 'Virat Kohli'], answer: 1, explain: 'AB de Villiers ne 31 balls par century banayi thi — ODI ki tez tareen.' },
  { q: 'Pakistan ka national game konsa hai?', options: ['Cricket', 'Hockey', 'Football', 'Squash'], answer: 1, explain: 'Field hockey Pakistan ka national game hai.' },
  { q: 'Light ki speed takreeban kitni hai?', options: ['300 km/s', '3,000 km/s', '300,000 km/s', '30,000 km/s'], answer: 2, explain: 'Light takreeban 300,000 km per second chalti hai.' },
  { q: 'Mount Everest kis country mein hai?', options: ['Pakistan', 'Nepal', 'India', 'China'], answer: 1, explain: 'Everest Nepal mein hai; Pakistan mein duniya ki dusri unchi choti K2 hai.' },
  { q: 'Test cricket mein sab se zyada runs kis ke hain?', options: ['Ricky Ponting', 'Sachin Tendulkar', 'Brian Lara', 'Jacques Kallis'], answer: 1, explain: 'Sachin Tendulkar ke Test cricket mein sab se zyada runs hain (15,921).' }
];
const LETTERS = ['A', 'B', 'C', 'D'];

function scoreboardText(game) {
  const rows = Object.values(game.scores).sort((a, b) => b.score - a.score);
  if (!rows.length) return 'Abhi kisi ke points nahi.';
  return rows.map((r, i) => `${i + 1}. ${r.name} — ${r.score} point${r.score === 1 ? '' : 's'}`).join('\n');
}
function questionText(game) {
  const item = QUESTION_BANK[game.questions[game.qIndex]];
  const opts = item.options.map((o, i) => `${LETTERS[i]}. ${o}`).join('\n');
  return `Sawal ${game.qIndex + 1}/${game.questions.length}:\n${item.q}\n${opts}\n\nJawab ke liye sirf letter bhejo: A, B, C ya D.`;
}
function startGame(convId) {
  const idx = QUESTION_BANK.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[idx[i], idx[j]] = [idx[j], idx[i]]; }
  const game = { active: true, qIndex: 0, questions: idx.slice(0, 5), scores: {}, attempts: 0 };
  db.games[convId] = game;
  saveDb();
  postMessage(convId, AI_ID, 'Quiz shuru! 5 sawal honge. Har sahi jawab = 1 point.\n\n' + questionText(game));
}
function endGame(convId, early) {
  const game = db.games[convId];
  if (!game) return;
  game.active = false;
  saveDb();
  postMessage(convId, AI_ID, (early ? 'Game band kar diya gaya.\n' : 'Quiz khatam!\n') + 'Final Scoreboard:\n' + scoreboardText(game) + '\n\nPhir khelne ke liye "@ai game khelo" likho.');
}
function handleGameAnswer(conv, sender, letterIdx) {
  const game = db.games[conv.id];
  const item = QUESTION_BANK[game.questions[game.qIndex]];
  const name = sender.name;
  if (!game.scores[sender.id]) game.scores[sender.id] = { name, score: 0 };
  if (letterIdx === item.answer) {
    game.scores[sender.id].score += 1;
    game.qIndex += 1;
    game.attempts = 0;
    saveDb();
    if (game.qIndex >= game.questions.length) {
      postMessage(conv.id, AI_ID, `Bilkul sahi, ${name}! +1 point.\n${item.explain}`);
      endGame(conv.id, false);
    } else {
      postMessage(conv.id, AI_ID, `Bilkul sahi, ${name}! +1 point.\n${item.explain}\n\nScore:\n${scoreboardText(game)}\n\n` + questionText(game));
    }
  } else {
    game.attempts += 1;
    if (game.attempts >= 3) {
      game.qIndex += 1;
      game.attempts = 0;
      saveDb();
      const msg = `3 ghalat koshishen ho gayin. Sahi jawab tha: ${LETTERS[item.answer]}. ${item.options[item.answer]}.\n${item.explain}`;
      if (game.qIndex >= game.questions.length) {
        postMessage(conv.id, AI_ID, msg);
        endGame(conv.id, false);
      } else {
        postMessage(conv.id, AI_ID, msg + '\n\n' + questionText(game));
      }
    } else {
      saveDb();
      postMessage(conv.id, AI_ID, `Ghalat, ${name}. Dobara try karo — ${3 - game.attempts} koshish baqi hai.`);
    }
  }
}

/* ---------------- message flow (AI + games) ---------------- */
function onHumanMessage(conv, sender, text) {
  const lower = text.toLowerCase();
  const game = db.games[conv.id];
  const mentionsAi = lower.includes('@ai') || conv.type === 'ai';

  // quiz answers: a bare letter A-D while a game is active in this chat
  const bare = text.trim();
  if (game && game.active && /^[a-dA-D]$/.test(bare)) {
    handleGameAnswer(conv, sender, LETTERS.indexOf(bare.toUpperCase()));
    return;
  }
  if (mentionsAi && game && game.active && /(band|stop|khatam|end|ruk)/.test(lower)) {
    endGame(conv.id, true);
    return;
  }
  if (mentionsAi && /(game|quiz|khelo|khelen|khelna|play)/.test(lower)) {
    if (game && game.active) {
      postMessage(conv.id, AI_ID, 'Game pehle se chal raha hai!\n\n' + questionText(game));
    } else {
      startGame(conv.id);
    }
    return;
  }
  if (mentionsAi) {
    const question = text.replace(/@ai/gi, '').trim() || text;
    aiReply(conv.id, question).catch(() => {});
  }
}

/* ---------------- HTTP API ---------------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    /* ----- auth ----- */
    if (p === '/api/signup' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const username = String(b.username || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (name.length < 2) return sendJson(res, 400, { error: 'Naam kam az kam 2 characters ka ho.' });
      if (!/^[a-z0-9_]{3,20}$/.test(username)) return sendJson(res, 400, { error: 'Username 3-20 characters: sirf letters, numbers ya _ .' });
      if (password.length < 4) return sendJson(res, 400, { error: 'Password kam az kam 4 characters ka ho.' });
      if (username === 'ai') return sendJson(res, 400, { error: 'Ye username AI Dost ke liye reserved hai.' });
      if (findUserByUsername(username)) return sendJson(res, 400, { error: 'Ye username pehle se liya hua hai.' });
      const user = makeUser(name, username, password);
      db.users.push(user);
      const token = crypto.randomBytes(24).toString('hex');
      db.sessions[token] = user.id;
      saveDb();
      getOrCreateAiDm(user.id);
      return sendJson(res, 200, { token, user: publicUser(user) });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const user = findUserByUsername(b.username);
      if (!user || !checkPassword(user, String(b.password || ''))) {
        return sendJson(res, 401, { error: 'Username ya password ghalat hai.' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      db.sessions[token] = user.id;
      saveDb();
      getOrCreateAiDm(user.id);
      return sendJson(res, 200, { token, user: publicUser(user) });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
      delete db.sessions[token];
      saveDb();
      return sendJson(res, 200, { ok: true });
    }

    /* ----- everything below needs login ----- */
    const me = authUser(req);
    if (p.startsWith('/api/')) {
      if (!me) return sendJson(res, 401, { error: 'Login required' });
    } else {
      return serveStatic(req, res, p);
    }

    if (p === '/api/me' && req.method === 'GET') {
      return sendJson(res, 200, { user: publicUser(me) });
    }
    if (p === '/api/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase().trim();
      let results = db.users.filter(u => u.id !== me.id);
      if (q) results = results.filter(u => u.username.includes(q) || u.name.toLowerCase().includes(q));
      return sendJson(res, 200, { users: results.slice(0, 25).map(publicUser) });
    }
    if (p === '/api/contacts' && req.method === 'GET') {
      const ids = db.contacts[me.id] || [];
      return sendJson(res, 200, { contacts: ids.map(id => { const u = findUserById(id); return u ? publicUser(u) : null; }).filter(Boolean) });
    }
    if (p === '/api/contacts' && req.method === 'POST') {
      const b = await readBody(req);
      const target = findUserByUsername(b.username);
      if (!target) return sendJson(res, 404, { error: 'Is username ka koi user nahi mila.' });
      if (target.id === me.id) return sendJson(res, 400, { error: 'Khud ko contact nahi bana sakte.' });
      if (!db.contacts[me.id]) db.contacts[me.id] = [];
      if (!db.contacts[me.id].includes(target.id)) db.contacts[me.id].push(target.id);
      saveDb();
      return sendJson(res, 200, { contact: publicUser(target) });
    }

    if (p === '/api/conversations' && req.method === 'GET') {
      getOrCreateAiDm(me.id);
      const list = db.conversations
        .filter(c => c.members.includes(me.id))
        .map(c => convForClient(c, me.id))
        .sort((a, b) => (a.type === 'ai' ? -1 : b.type === 'ai' ? 1 : b.lastAt - a.lastAt));
      return sendJson(res, 200, { conversations: list });
    }
    if (p === '/api/conversations/dm' && req.method === 'POST') {
      const b = await readBody(req);
      const target = findUserByUsername(b.username);
      if (!target) return sendJson(res, 404, { error: 'User nahi mila.' });
      let conv = db.conversations.find(c => c.type === 'dm' && c.members.includes(me.id) && c.members.includes(target.id));
      if (!conv) {
        conv = { id: uid(), type: 'dm', name: '', members: [me.id, target.id], createdBy: me.id, createdAt: Date.now(), lastAt: Date.now() };
        db.conversations.push(conv);
        saveDb();
      }
      return sendJson(res, 200, { conversation: convForClient(conv, me.id) });
    }
    if (p === '/api/conversations/group' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const usernames = Array.isArray(b.members) ? b.members : [];
      const memberIds = [me.id];
      for (const un of usernames) {
        const u = findUserByUsername(un);
        if (u && !memberIds.includes(u.id)) memberIds.push(u.id);
      }
      if (b.includeAI && !memberIds.includes(AI_ID)) memberIds.push(AI_ID);
      if (memberIds.filter(id => id !== AI_ID).length < 2) {
        return sendJson(res, 400, { error: 'Group ke liye kam az kam 1 aur banda select karo.' });
      }
      const conv = { id: uid(), type: 'group', name: name || 'Group', members: memberIds, createdBy: me.id, createdAt: Date.now(), lastAt: Date.now() };
      db.conversations.push(conv);
      saveDb();
      postMessage(conv.id, me.id, `${me.name} ne group "${conv.name}" banaya.`);
      if (memberIds.includes(AI_ID)) {
        postMessage(conv.id, AI_ID, `Assalam-o-Alaikum! Main AI Dost is group ka participant hun. "@ai" likh kar mujh se kuch bhi pooch sakte ho, aur "@ai game khelo" se quiz shuru hoga.`);
      }
      return sendJson(res, 200, { conversation: convForClient(conv, me.id) });
    }

    const msgMatch = p.match(/^\/api\/conversations\/([a-z0-9]+)\/messages$/);
    if (msgMatch) {
      const conv = db.conversations.find(c => c.id === msgMatch[1]);
      if (!conv || !conv.members.includes(me.id)) return sendJson(res, 404, { error: 'Chat nahi mili.' });
      if (req.method === 'GET') {
        const after = url.searchParams.get('after') || '';
        let msgs = db.messages.filter(m => m.convId === conv.id);
        if (after) {
          const idx = msgs.findIndex(m => m.id === after);
          if (idx >= 0) msgs = msgs.slice(idx + 1);
        }
        return sendJson(res, 200, {
          messages: msgs.slice(-200),
          aiTyping: !!(aiTyping[conv.id] && Date.now() - aiTyping[conv.id] < 30000),
          gameActive: !!(db.games[conv.id] && db.games[conv.id].active)
        });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const text = String(b.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'Message khaali hai.' });
        if (text.length > 2000) return sendJson(res, 400, { error: 'Message bohat lamba hai.' });
        const msg = postMessage(conv.id, me.id, text);
        onHumanMessage(conv, me, text);
        return sendJson(res, 200, { message: msg });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return sendJson(res, 500, { error: 'Server error' });
  }
});

/* ---------------- static files ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, p) {
  let file = p === '/' ? '/index.html' : p;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
}

server.listen(PORT, HOST, () => {
  console.log(`Chat App server running on http://${HOST}:${PORT}`);
});
