// Chat App — Deno Deploy version (Deno.serve + Deno KV).
// Same app/features/API as the Node version (../chat-app-deploy), ported to:
//   - Deno KV for ALL persistent state (users, sessions, contacts,
//     conversations, messages, quiz/game state) — no local files.
//   - Passwords hashed with PBKDF2-HMAC-SHA256 (WebCrypto) + per-user salt.
//   - UI assets embedded as string constants (assets.js) — no runtime file reads.
// Features: signup/login, contacts, 1-to-1 chat, group chats, AI participant
// "AI Dost" (keyless Pollinations text API called server-side, with a built-in
// fallback), and "@ai game khelo" quiz games with score tracking.
// Realtime: short polling (same as Node version).

import { INDEX_HTML, STYLE_CSS, APP_JS, MANIFEST_JSON } from "./assets.js";

const AI_ID = "ai";
const AI_NAME = "AI Dost";

const kv = await Deno.openKv();

/* ---------------- helpers ---------------- */
function uid() {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function randomHex(bytes) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}
async function hashPassword(password, saltHex) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: hexToBytes(saltHex), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function makeUser(name, username, password) {
  const salt = randomHex(16);
  return {
    id: uid(),
    name,
    username,
    salt,
    passHash: await hashPassword(password, salt),
    createdAt: Date.now(),
  };
}
async function checkPassword(user, password) {
  const h = await hashPassword(password, user.salt);
  if (h.length !== user.passHash.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ user.passHash.charCodeAt(i);
  return diff === 0;
}
function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username };
}

/* ---------------- KV data access ---------------- */
async function findUserByUsername(username) {
  const idRes = await kv.get(["usernames", String(username || "").toLowerCase()]);
  if (!idRes.value) return null;
  const res = await kv.get(["users", idRes.value]);
  return res.value || null;
}
async function findUserById(id) {
  if (id === AI_ID) return { id: AI_ID, name: AI_NAME, username: "ai", isAI: true };
  const res = await kv.get(["users", id]);
  return res.value || null;
}
async function displayName(id) {
  const u = await findUserById(id);
  return u ? u.name : "Unknown";
}
async function getContacts(userId) {
  const res = await kv.get(["contacts", userId]);
  return res.value || [];
}
async function getConv(convId) {
  const res = await kv.get(["convs", convId]);
  return res.value || null;
}
async function saveConv(conv) {
  await kv.set(["convs", conv.id], conv);
  for (const m of conv.members) {
    if (m !== AI_ID) await kv.set(["user_convs", m, conv.id], conv.id);
  }
}
async function listUserConvs(userId) {
  const convs = [];
  for await (const entry of kv.list({ prefix: ["user_convs", userId] })) {
    const conv = await getConv(entry.value);
    if (conv) convs.push(conv);
  }
  return convs;
}
function msgKey(convId, msg) {
  return ["msgs", convId, String(msg.ts).padStart(16, "0") + "_" + msg.id];
}
async function listMessages(convId) {
  const msgs = [];
  for await (const entry of kv.list({ prefix: ["msgs", convId] })) {
    msgs.push(entry.value);
  }
  return msgs;
}
async function getGame(convId) {
  const res = await kv.get(["games", convId]);
  return res.value || null;
}

/* ---------------- conversations ---------------- */
async function getOrCreateAiDm(userId) {
  const convs = await listUserConvs(userId);
  let conv = convs.find((c) => c.type === "ai" && c.members.includes(userId));
  if (!conv) {
    conv = {
      id: uid(),
      type: "ai",
      name: AI_NAME,
      members: [userId, AI_ID],
      createdBy: userId,
      createdAt: Date.now(),
      lastAt: Date.now(),
    };
    await saveConv(conv);
  }
  return conv;
}
async function convForClient(conv, userId) {
  const others = conv.members.filter((m) => m !== userId);
  let title = conv.name || "";
  if (conv.type === "dm") title = await displayName(others[0]);
  if (conv.type === "ai") title = AI_NAME;
  const msgs = await listMessages(conv.id);
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  const members = [];
  for (const id of conv.members) {
    members.push({ id, name: await displayName(id), isAI: id === AI_ID });
  }
  const game = await getGame(conv.id);
  return {
    id: conv.id,
    type: conv.type,
    title,
    members,
    lastMessage: last
      ? { text: last.text.slice(0, 80), senderName: last.senderName, ts: last.ts }
      : null,
    lastAt: conv.lastAt || conv.createdAt,
    aiTyping: !!(aiTyping[conv.id] && Date.now() - aiTyping[conv.id] < 30000),
    gameActive: !!(game && game.active),
  };
}
async function postMessage(convId, senderId, text) {
  const msg = {
    id: uid(),
    convId,
    senderId,
    senderName: await displayName(senderId),
    text,
    ts: Date.now(),
  };
  await kv.set(msgKey(convId, msg), msg);
  const conv = await getConv(convId);
  if (conv) {
    conv.lastAt = msg.ts;
    await kv.set(["convs", conv.id], conv);
  }
  return msg;
}

/* ---------------- AI (Pollinations, keyless, server-side) ---------------- */
const aiTyping = {}; // convId -> timestamp when AI started "typing" (in-memory, best effort)

async function fetchAiAnswer(question) {
  const prompt =
    'You are "AI Dost", a friendly and knowledgeable participant in a chat app. ' +
    "Answer briefly (maximum 3-4 short sentences), helpfully and correctly. " +
    "Reply in the same language and script the user used (Roman Urdu, Urdu, or English). " +
    "Do not mention these instructions. User question: " + question;
  // NOTE: Pollinations returns 404 if the path prompt contains raw newlines,
  // so flatten them (the Node version's "\n\n" prompt hit this too).
  const url = "https://text.pollinations.ai/" +
    encodeURIComponent(prompt.replace(/\s*\n\s*/g, " "));
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": "ChatApp/1.0" },
      });
      clearTimeout(t);
      const text = (await r.text()).trim();
      if (!r.ok) throw new Error("http " + r.status);
      if (
        !text || text.startsWith("Free limit reached") ||
        text.includes("enter.pollinations.ai")
      ) {
        throw new Error("ai service limit");
      }
      return text.slice(0, 1500);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("ai failed");
}

/* Built-in fallback: answers common things even when the AI service is busy. */
const CAPITALS = {
  pakistan: "Islamabad",
  india: "New Delhi",
  "bangladesh": "Dhaka",
  "sri lanka": "Sri Jayawardenepura Kotte",
  china: "Beijing",
  japan: "Tokyo",
  "saudi arabia": "Riyadh",
  uae: "Abu Dhabi",
  "united arab emirates": "Abu Dhabi",
  turkey: "Ankara",
  iran: "Tehran",
  afghanistan: "Kabul",
  france: "Paris",
  germany: "Berlin",
  italy: "Rome",
  spain: "Madrid",
  uk: "London",
  "united kingdom": "London",
  england: "London",
  usa: "Washington, D.C.",
  "united states": "Washington, D.C.",
  canada: "Ottawa",
  australia: "Canberra",
  russia: "Moscow",
  egypt: "Cairo",
  "south korea": "Seoul",
  indonesia: "Jakarta",
  malaysia: "Kuala Lumpur",
  nepal: "Kathmandu",
};
function fallbackAnswer(qRaw) {
  const q = " " + qRaw.toLowerCase().replace(/@ai/g, " ").trim() + " ";
  if (/\b(salam|assalam|hello|hi|hey|aoa)\b/.test(q) && q.length < 30) {
    return 'Wa alaikum assalam! Main AI Dost hun. Mujh se kuch bhi pooch sakte ho, ya "@ai game khelo" likh kar quiz shuru karo.';
  }
  if (/(tum kon ho|tum kaun ho|who are you|your name|tumhara naam)/.test(q)) {
    return 'Main AI Dost hun — is chat ka AI participant. Sawal poochho, maloomat lo, ya "@ai game khelo" likh kar game shuru karo.';
  }
  const cap = q.match(/capital of ([a-z ]+?)[?.! ]*$/i) ||
    q.match(/([a-z ]+?) ka capital/) || q.match(/([a-z ]+?) ki capital/);
  if (cap) {
    const country = cap[1].trim().toLowerCase();
    if (CAPITALS[country]) {
      return `The capital of ${
        country.replace(/\b\w/g, (c) => c.toUpperCase())
      } is ${CAPITALS[country]}.`;
    }
  }
  const math = q.match(/(\d+(?:\.\d+)?)\s*([+\-*/x])\s*(\d+(?:\.\d+)?)/);
  if (math) {
    const a = parseFloat(math[1]), b = parseFloat(math[3]);
    const op = math[2] === "x" ? "*" : math[2];
    let r = null;
    if (op === "+") r = a + b;
    else if (op === "-") r = a - b;
    else if (op === "*") r = a * b;
    else if (op === "/" && b !== 0) r = a / b;
    if (r !== null) return `${a} ${op} ${b} = ${Math.round(r * 100) / 100}.`;
  }
  if (/(best|bestt|achi|achhi|best team).*(cricket|team)|cricket.*(best|achi)/.test(q)) {
    return 'Cricket mein "best team" format par depend karta hai. Australia historically sab se zyada kamyab hai (sab se zyada World Cups), India recent years mein bohat mazboot hai, aur Pakistan unpredictable lekin kisi bhi din kisi ko bhi hara sakta hai. T20, ODI aur Test — teeno ka jawab mukhtalif hota hai.';
  }
  if (/pakistan.*(match|jeet|haar|score)|score kya/.test(q)) {
    return "Live score ke liye mujhe internet ki live feed nahi milti — score ke liye koi sports app check karo. Lekin cricket ke rules, records aur history par jo poochho, jawab dun ga.";
  }
  return 'AI service is waqt busy hai (free limit), is liye is sawal ka jawab abhi nahi de pa raha. Thodi dair baad phir "@ai" likh kar try karo. Tab tak "@ai game khelo" likh kar quiz khel sakte ho — wo hamesha chalta hai.';
}

async function aiReply(convId, question) {
  aiTyping[convId] = Date.now();
  let answer;
  try {
    answer = await fetchAiAnswer(question);
  } catch (_e) {
    answer = fallbackAnswer(question);
  }
  delete aiTyping[convId];
  await postMessage(convId, AI_ID, answer);
}

/* ---------------- Quiz game ---------------- */
const QUESTION_BANK = [
  { q: "Pakistan ka capital konsa hai?", options: ["Karachi", "Lahore", "Islamabad", "Peshawar"], answer: 2, explain: "Islamabad 1960s mein Pakistan ka planned capital bana." },
  { q: "Cricket World Cup sab se zyada dafa kis team ne jeeta hai?", options: ["India", "Australia", "Pakistan", "England"], answer: 1, explain: "Australia ne sab se zyada ODI World Cups jeete hain." },
  { q: "Insaan ke jism mein sab se bari haddi (bone) konsi hai?", options: ["Rib", "Femur (thigh bone)", "Skull", "Spine"], answer: 1, explain: "Femur, yani tang ki haddi, sab se lambi aur mazboot haddi hai." },
  { q: "Pakistan ne ODI World Cup kab jeeta tha?", options: ["1987", "1992", "1996", "1999"], answer: 1, explain: "1992 mein Imran Khan ki captaincy mein Pakistan ne World Cup jeeta." },
  { q: "Duniya ka sab se bara samandar (ocean) konsa hai?", options: ["Atlantic", "Indian", "Arctic", "Pacific"], answer: 3, explain: "Pacific Ocean duniya ka sab se bara aur gehra samandar hai." },
  { q: "Water ka chemical formula kya hai?", options: ["CO2", "H2O", "O2", "NaCl"], answer: 1, explain: "H2O — 2 hydrogen aur 1 oxygen atom." },
  { q: "T20 World Cup 2009 kis ne jeeta tha?", options: ["India", "Sri Lanka", "Pakistan", "Australia"], answer: 2, explain: "2009 mein Younis Khan ki captaincy mein Pakistan ne T20 World Cup jeeta." },
  { q: "Suraj se sab se qareeb planet konsa hai?", options: ["Venus", "Mercury", "Mars", "Earth"], answer: 1, explain: "Mercury suraj se sab se qareeb hai." },
  { q: "Quaid-e-Azam Muhammad Ali Jinnah ki paidaish kab hui?", options: ["1876", "1888", "1901", "1869"], answer: 0, explain: "Quaid-e-Azam 25 December 1876 ko Karachi mein paida hue." },
  { q: "Cricket mein aik over mein kitni balls hoti hain?", options: ["4", "5", "6", "8"], answer: 2, explain: "Aik standard over mein 6 legal balls hoti hain." },
  { q: "Duniya ki sab se lambi river konsi hai?", options: ["Amazon", "Nile", "Yangtze", "Indus"], answer: 1, explain: "Nile takreeban 6,650 km lambi hai." },
  { q: "Fastest century (100) ODI mein kis ke naam ka mashhoor record raha?", options: ["Shahid Afridi", "AB de Villiers", "Chris Gayle", "Virat Kohli"], answer: 1, explain: "AB de Villiers ne 31 balls par century banayi thi — ODI ki tez tareen." },
  { q: "Pakistan ka national game konsa hai?", options: ["Cricket", "Hockey", "Football", "Squash"], answer: 1, explain: "Field hockey Pakistan ka national game hai." },
  { q: "Light ki speed takreeban kitni hai?", options: ["300 km/s", "3,000 km/s", "300,000 km/s", "30,000 km/s"], answer: 2, explain: "Light takreeban 300,000 km per second chalti hai." },
  { q: "Mount Everest kis country mein hai?", options: ["Pakistan", "Nepal", "India", "China"], answer: 1, explain: "Everest Nepal mein hai; Pakistan mein duniya ki dusri unchi choti K2 hai." },
  { q: "Test cricket mein sab se zyada runs kis ke hain?", options: ["Ricky Ponting", "Sachin Tendulkar", "Brian Lara", "Jacques Kallis"], answer: 1, explain: "Sachin Tendulkar ke Test cricket mein sab se zyada runs hain (15,921)." },
];
const LETTERS = ["A", "B", "C", "D"];

function scoreboardText(game) {
  const rows = Object.values(game.scores).sort((a, b) => b.score - a.score);
  if (!rows.length) return "Abhi kisi ke points nahi.";
  return rows.map((r, i) =>
    `${i + 1}. ${r.name} — ${r.score} point${r.score === 1 ? "" : "s"}`
  ).join("\n");
}
function questionText(game) {
  const item = QUESTION_BANK[game.questions[game.qIndex]];
  const opts = item.options.map((o, i) => `${LETTERS[i]}. ${o}`).join("\n");
  return `Sawal ${game.qIndex + 1}/${game.questions.length}:\n${item.q}\n${opts}\n\nJawab ke liye sirf letter bhejo: A, B, C ya D.`;
}
async function startGame(convId) {
  const idx = QUESTION_BANK.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const game = {
    active: true,
    qIndex: 0,
    questions: idx.slice(0, 5),
    scores: {},
    attempts: 0,
  };
  await kv.set(["games", convId], game);
  await postMessage(
    convId,
    AI_ID,
    "Quiz shuru! 5 sawal honge. Har sahi jawab = 1 point.\n\n" + questionText(game),
  );
}
async function endGame(convId, early) {
  const game = await getGame(convId);
  if (!game) return;
  game.active = false;
  await kv.set(["games", convId], game);
  await postMessage(
    convId,
    AI_ID,
    (early ? "Game band kar diya gaya.\n" : "Quiz khatam!\n") +
      "Final Scoreboard:\n" + scoreboardText(game) +
      '\n\nPhir khelne ke liye "@ai game khelo" likho.',
  );
}
async function handleGameAnswer(conv, sender, letterIdx) {
  const game = await getGame(conv.id);
  const item = QUESTION_BANK[game.questions[game.qIndex]];
  const name = sender.name;
  if (!game.scores[sender.id]) game.scores[sender.id] = { name, score: 0 };
  if (letterIdx === item.answer) {
    game.scores[sender.id].score += 1;
    game.qIndex += 1;
    game.attempts = 0;
    await kv.set(["games", conv.id], game);
    if (game.qIndex >= game.questions.length) {
      await postMessage(conv.id, AI_ID, `Bilkul sahi, ${name}! +1 point.\n${item.explain}`);
      await endGame(conv.id, false);
    } else {
      await postMessage(
        conv.id,
        AI_ID,
        `Bilkul sahi, ${name}! +1 point.\n${item.explain}\n\nScore:\n${
          scoreboardText(game)
        }\n\n` + questionText(game),
      );
    }
  } else {
    game.attempts += 1;
    if (game.attempts >= 3) {
      game.qIndex += 1;
      game.attempts = 0;
      await kv.set(["games", conv.id], game);
      const msg = `3 ghalat koshishen ho gayin. Sahi jawab tha: ${LETTERS[item.answer]}. ${item.options[item.answer]}.\n${item.explain}`;
      if (game.qIndex >= game.questions.length) {
        await postMessage(conv.id, AI_ID, msg);
        await endGame(conv.id, false);
      } else {
        await postMessage(conv.id, AI_ID, msg + "\n\n" + questionText(game));
      }
    } else {
      await kv.set(["games", conv.id], game);
      await postMessage(
        conv.id,
        AI_ID,
        `Ghalat, ${name}. Dobara try karo — ${3 - game.attempts} koshish baqi hai.`,
      );
    }
  }
}

/* ---------------- message flow (AI + games) ---------------- */
async function onHumanMessage(conv, sender, text) {
  const lower = text.toLowerCase();
  const game = await getGame(conv.id);
  const mentionsAi = lower.includes("@ai") || conv.type === "ai";

  // quiz answers: a bare letter A-D while a game is active in this chat
  const bare = text.trim();
  if (game && game.active && /^[a-dA-D]$/.test(bare)) {
    await handleGameAnswer(conv, sender, LETTERS.indexOf(bare.toUpperCase()));
    return;
  }
  if (mentionsAi && game && game.active && /(band|stop|khatam|end|ruk)/.test(lower)) {
    await endGame(conv.id, true);
    return;
  }
  if (mentionsAi && /(game|quiz|khelo|khelen|khelna|play)/.test(lower)) {
    if (game && game.active) {
      await postMessage(conv.id, AI_ID, "Game pehle se chal raha hai!\n\n" + questionText(game));
    } else {
      await startGame(conv.id);
    }
    return;
  }
  if (mentionsAi) {
    const question = text.replace(/@ai/gi, "").trim() || text;
    aiReply(conv.id, question).catch(() => {}); // fire-and-forget, like the Node version
  }
}

/* ---------------- HTTP API ---------------- */
function sendJson(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
async function readBody(req) {
  try {
    return await req.json();
  } catch (_e) {
    return {};
  }
}
async function authUser(req) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") ||
    req.headers.get("x-auth") || "";
  if (!token) return null;
  const sess = await kv.get(["sessions", token]);
  if (!sess.value) return null;
  return await findUserById(sess.value);
}

const STATIC = {
  "/": [INDEX_HTML, "text/html; charset=utf-8"],
  "/index.html": [INDEX_HTML, "text/html; charset=utf-8"],
  "/style.css": [STYLE_CSS, "text/css; charset=utf-8"],
  "/app.js": [APP_JS, "text/javascript; charset=utf-8"],
  "/manifest.json": [MANIFEST_JSON, "application/json"],
};

async function handler(req) {
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    /* ----- auth ----- */
    if (p === "/api/signup" && req.method === "POST") {
      const b = await readBody(req);
      const name = String(b.name || "").trim();
      const username = String(b.username || "").trim().toLowerCase();
      const password = String(b.password || "");
      if (name.length < 2) {
        return sendJson(400, { error: "Naam kam az kam 2 characters ka ho." });
      }
      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        return sendJson(400, { error: "Username 3-20 characters: sirf letters, numbers ya _ ." });
      }
      if (password.length < 4) {
        return sendJson(400, { error: "Password kam az kam 4 characters ka ho." });
      }
      if (username === "ai") {
        return sendJson(400, { error: "Ye username AI Dost ke liye reserved hai." });
      }
      if (await findUserByUsername(username)) {
        return sendJson(400, { error: "Ye username pehle se liya hua hai." });
      }
      const user = await makeUser(name, username, password);
      await kv.set(["users", user.id], user);
      await kv.set(["usernames", user.username], user.id);
      const token = randomHex(24);
      await kv.set(["sessions", token], user.id);
      await getOrCreateAiDm(user.id);
      return sendJson(200, { token, user: publicUser(user) });
    }
    if (p === "/api/login" && req.method === "POST") {
      const b = await readBody(req);
      const user = await findUserByUsername(b.username);
      if (!user || !(await checkPassword(user, String(b.password || "")))) {
        return sendJson(401, { error: "Username ya password ghalat hai." });
      }
      const token = randomHex(24);
      await kv.set(["sessions", token], user.id);
      await getOrCreateAiDm(user.id);
      return sendJson(200, { token, user: publicUser(user) });
    }
    if (p === "/api/logout" && req.method === "POST") {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (token) await kv.delete(["sessions", token]);
      return sendJson(200, { ok: true });
    }

    /* ----- everything below needs login ----- */
    const me = await authUser(req);
    if (p.startsWith("/api/")) {
      if (!me) return sendJson(401, { error: "Login required" });
    } else {
      const asset = STATIC[p];
      if (asset) {
        return new Response(asset[0], { headers: { "Content-Type": asset[1] } });
      }
      return new Response("Not found", { status: 404 });
    }

    if (p === "/api/me" && req.method === "GET") {
      return sendJson(200, { user: publicUser(me) });
    }
    if (p === "/api/search" && req.method === "GET") {
      const q = (url.searchParams.get("q") || "").toLowerCase().trim();
      const results = [];
      for await (const entry of kv.list({ prefix: ["users"] })) {
        const u = entry.value;
        if (u.id === me.id) continue;
        if (q && !(u.username.includes(q) || u.name.toLowerCase().includes(q))) continue;
        results.push(u);
        if (results.length >= 25) break;
      }
      return sendJson(200, { users: results.map(publicUser) });
    }
    if (p === "/api/contacts" && req.method === "GET") {
      const ids = await getContacts(me.id);
      const contacts = [];
      for (const id of ids) {
        const u = await findUserById(id);
        if (u) contacts.push(publicUser(u));
      }
      return sendJson(200, { contacts });
    }
    if (p === "/api/contacts" && req.method === "POST") {
      const b = await readBody(req);
      const target = await findUserByUsername(b.username);
      if (!target) return sendJson(404, { error: "Is username ka koi user nahi mila." });
      if (target.id === me.id) {
        return sendJson(400, { error: "Khud ko contact nahi bana sakte." });
      }
      const ids = await getContacts(me.id);
      if (!ids.includes(target.id)) {
        ids.push(target.id);
        await kv.set(["contacts", me.id], ids);
      }
      return sendJson(200, { contact: publicUser(target) });
    }

    if (p === "/api/conversations" && req.method === "GET") {
      await getOrCreateAiDm(me.id);
      const convs = await listUserConvs(me.id);
      const list = [];
      for (const c of convs) list.push(await convForClient(c, me.id));
      list.sort((a, b) =>
        a.type === "ai" ? -1 : b.type === "ai" ? 1 : b.lastAt - a.lastAt
      );
      return sendJson(200, { conversations: list });
    }
    if (p === "/api/conversations/dm" && req.method === "POST") {
      const b = await readBody(req);
      const target = await findUserByUsername(b.username);
      if (!target) return sendJson(404, { error: "User nahi mila." });
      const convs = await listUserConvs(me.id);
      let conv = convs.find((c) =>
        c.type === "dm" && c.members.includes(me.id) && c.members.includes(target.id)
      );
      if (!conv) {
        conv = {
          id: uid(),
          type: "dm",
          name: "",
          members: [me.id, target.id],
          createdBy: me.id,
          createdAt: Date.now(),
          lastAt: Date.now(),
        };
        await saveConv(conv);
      }
      return sendJson(200, { conversation: await convForClient(conv, me.id) });
    }
    if (p === "/api/conversations/group" && req.method === "POST") {
      const b = await readBody(req);
      const name = String(b.name || "").trim();
      const usernames = Array.isArray(b.members) ? b.members : [];
      const memberIds = [me.id];
      for (const un of usernames) {
        const u = await findUserByUsername(un);
        if (u && !memberIds.includes(u.id)) memberIds.push(u.id);
      }
      if (b.includeAI && !memberIds.includes(AI_ID)) memberIds.push(AI_ID);
      if (memberIds.filter((id) => id !== AI_ID).length < 2) {
        return sendJson(400, { error: "Group ke liye kam az kam 1 aur banda select karo." });
      }
      const conv = {
        id: uid(),
        type: "group",
        name: name || "Group",
        members: memberIds,
        createdBy: me.id,
        createdAt: Date.now(),
        lastAt: Date.now(),
      };
      await saveConv(conv);
      await postMessage(conv.id, me.id, `${me.name} ne group "${conv.name}" banaya.`);
      if (memberIds.includes(AI_ID)) {
        await postMessage(
          conv.id,
          AI_ID,
          'Assalam-o-Alaikum! Main AI Dost is group ka participant hun. "@ai" likh kar mujh se kuch bhi pooch sakte ho, aur "@ai game khelo" se quiz shuru hoga.',
        );
      }
      return sendJson(200, { conversation: await convForClient(conv, me.id) });
    }

    const msgMatch = p.match(/^\/api\/conversations\/([a-z0-9]+)\/messages$/);
    if (msgMatch) {
      const conv = await getConv(msgMatch[1]);
      if (!conv || !conv.members.includes(me.id)) {
        return sendJson(404, { error: "Chat nahi mili." });
      }
      if (req.method === "GET") {
        const after = url.searchParams.get("after") || "";
        let msgs = await listMessages(conv.id);
        if (after) {
          const idx = msgs.findIndex((m) => m.id === after);
          if (idx >= 0) msgs = msgs.slice(idx + 1);
        }
        const game = await getGame(conv.id);
        return sendJson(200, {
          messages: msgs.slice(-200),
          aiTyping: !!(aiTyping[conv.id] && Date.now() - aiTyping[conv.id] < 30000),
          gameActive: !!(game && game.active),
        });
      }
      if (req.method === "POST") {
        const b = await readBody(req);
        const text = String(b.text || "").trim();
        if (!text) return sendJson(400, { error: "Message khaali hai." });
        if (text.length > 2000) return sendJson(400, { error: "Message bohat lamba hai." });
        const msg = await postMessage(conv.id, me.id, text);
        await onHumanMessage(conv, me, text);
        return sendJson(200, { message: msg });
      }
    }

    return sendJson(404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    return sendJson(500, { error: "Server error" });
  }
}

const port = Number(Deno.env.get("PORT") ?? 8000);
Deno.serve({ port }, handler);
