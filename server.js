// Honey-Do List — real phone-to-phone syncing version.
// One Node.js server, no build step, no required dependencies.
// Run:  node server.js        (PORT env var respected, default 3000)
// Data: JSON file (DATA_FILE env var, default ./data.json next to this file)
//
// Optional Web Push: if the `web-push` package is installed (npm install),
// the server generates VAPID keys once, stores them in vapid.json, and sends
// push notifications. Without it, everything still works with in-app buzz
// notices. Set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT env vars
// to supply your own keys instead (recommended on hosts with ephemeral disks).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- storage ----------
let db = { lists: {} };
try {
  if (fs.existsSync(DATA_FILE)) db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch (e) {
  console.error('Could not read data file, starting fresh:', e.message);
  db = { lists: {} };
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db, null, 2), (err) => {
      if (err) return console.error('Save failed:', err.message);
      fs.rename(tmp, DATA_FILE, (err2) => {
        if (err2) console.error('Save rename failed:', err2.message);
      });
    });
  }, 100);
}

// ---------- helpers ----------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L confusion
function makeCode() {
  // 8 characters from a 31-char alphabet = ~850 billion combos.
  let code;
  do {
    code = Array.from(crypto.randomBytes(8))
      .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
      .join('');
  } while (db.lists[code]);
  return code;
}
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
function clean(str, max) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}
function publicList(list) {
  // Never send push subscriptions or anything private to clients.
  return {
    code: list.code,
    createdAt: list.createdAt,
    members: list.members.map((m) => ({ id: m.id, name: m.name, joinedAt: m.joinedAt })),
    tasks: list.tasks,
    events: list.events.slice(-50),
    updatedAt: list.updatedAt,
  };
}
function addEvent(list, type, actorId, text) {
  list.events.push({ id: id(), type, actorId, text, createdAt: now() });
  if (list.events.length > 200) list.events = list.events.slice(-200);
  list.updatedAt = now();
}

// ---------- rate limiting (code guessing) ----------
const joinAttempts = new Map(); // ip -> [timestamps]
function rateLimited(ip) {
  const t = Date.now();
  const arr = (joinAttempts.get(ip) || []).filter((x) => t - x < 10 * 60 * 1000);
  joinAttempts.set(ip, arr);
  return arr.length >= 20; // 20 failed joins per 10 minutes per IP
}
function recordFailedJoin(ip) {
  const arr = joinAttempts.get(ip) || [];
  arr.push(Date.now());
  joinAttempts.set(ip, arr);
}

// ---------- optional Web Push ----------
let webpush = null;
let vapidPublicKey = process.env.VAPID_PUBLIC_KEY || null;
try {
  webpush = require('web-push');
  let keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    const vapidFile = path.join(__dirname, 'vapid.json');
    if (fs.existsSync(vapidFile)) {
      keys = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
    } else {
      keys = webpush.generateVAPIDKeys();
      fs.writeFileSync(vapidFile, JSON.stringify(keys, null, 2), { mode: 0o600 });
      console.log('Generated VAPID keys -> vapid.json (keep this file private)');
    }
  }
  vapidPublicKey = keys.publicKey;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:honeydo@example.com',
    keys.publicKey,
    keys.privateKey
  );
  console.log('Web Push: ON');
} catch (e) {
  webpush = null;
  console.log('Web Push: off (run `npm install` to enable). In-app buzz notices still work.');
}
function sendPush(list, exceptMemberId, title, body) {
  if (!webpush) return;
  for (const member of list.members) {
    if (member.id === exceptMemberId) continue;
    for (const sub of member.pushSubs || []) {
      webpush
        .sendNotification(sub, JSON.stringify({ title, body, url: '/' }))
        .catch((err) => {
          if (err.statusCode === 404 || err.statusCode === 410) {
            member.pushSubs = member.pushSubs.filter((s) => s !== sub);
            save();
          }
        });
    }
  }
}

// ---------- http plumbing ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 100000) req.destroy(); // 100 KB cap
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
function serveStatic(req, res, pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    // SPA fallback: unknown paths get the app shell
    const index = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'X-Content-Type-Options': 'nosniff' });
    return res.end(fs.readFileSync(index));
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': file === 'sw.js' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(fs.readFileSync(full));
}

function getList(code) {
  return db.lists[String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')] || null;
}
function getMember(list, memberId) {
  return list.members.find((m) => m.id === memberId) || null;
}

// ---------- API ----------
async function handleApi(req, res, parts, query) {
  const ip = req.socket.remoteAddress || 'unknown';

  // GET /api/config — tells the frontend if push is available
  if (req.method === 'GET' && parts.join('/') === 'api/config') {
    return sendJson(res, 200, { pushEnabled: !!webpush, vapidPublicKey });
  }

  // POST /api/lists  { name }  -> create a list, get a couple code
  if (req.method === 'POST' && parts.join('/') === 'api/lists') {
    const body = await readBody(req);
    const name = clean(body.name, 40);
    if (!name) return sendJson(res, 400, { error: 'Please enter your name.' });
    const code = makeCode();
    const member = { id: id(), name, joinedAt: now(), pushSubs: [] };
    const list = {
      code, createdAt: now(), updatedAt: now(),
      members: [member], tasks: [], events: [],
    };
    db.lists[code] = list;
    addEvent(list, 'created', member.id, `${name} started your Honey-Do list.`);
    save();
    return sendJson(res, 201, { code, memberId: member.id, list: publicList(list) });
  }

  // Everything below: /api/lists/:code/...
  if (parts[0] === 'api' && parts[1] === 'lists' && parts[2]) {
    const list = getList(parts[2]);

    // POST /api/lists/:code/join  { name }
    if (req.method === 'POST' && parts[3] === 'join') {
      if (rateLimited(ip)) {
        return sendJson(res, 429, { error: 'Too many tries. Wait a few minutes and try again.' });
      }
      if (!list) {
        recordFailedJoin(ip);
        return sendJson(res, 404, { error: 'That code did not match a list. Check it and try again.' });
      }
      const body = await readBody(req);
      const name = clean(body.name, 40);
      if (!name) return sendJson(res, 400, { error: 'Please enter your name.' });
      // Rejoining with the same name (new phone, cleared storage) returns that seat.
      const existing = list.members.find(
        (m) => m.name.toLowerCase() === name.toLowerCase()
      );
      if (existing) {
        return sendJson(res, 200, { code: list.code, memberId: existing.id, list: publicList(list) });
      }
      if (list.members.length >= 2) {
        return sendJson(res, 409, {
          error: 'This list already has two people. If one of them is you, join with that exact name.',
        });
      }
      const member = { id: id(), name, joinedAt: now(), pushSubs: [] };
      list.members.push(member);
      addEvent(list, 'joined', member.id, `${name} joined the list.`);
      save();
      sendPush(list, member.id, 'Honey-Do List', `${name} joined your list!`);
      return sendJson(res, 200, { code: list.code, memberId: member.id, list: publicList(list) });
    }

    if (!list) return sendJson(res, 404, { error: 'List not found.' });

    // GET /api/lists/:code?memberId=  (the polling endpoint)
    if (req.method === 'GET' && parts.length === 3) {
      const member = getMember(list, query.get('memberId'));
      if (!member) return sendJson(res, 403, { error: 'You are not on this list.' });
      return sendJson(res, 200, { list: publicList(list) });
    }

    const body = req.method === 'POST' || req.method === 'PATCH' ? await readBody(req) : {};
    const member = getMember(list, body.memberId);
    if (!member) return sendJson(res, 403, { error: 'You are not on this list.' });
    const partner = list.members.find((m) => m.id !== member.id) || null;

    // POST /api/lists/:code/tasks  { memberId, title, notes, urgency, dueDate, reward }
    if (req.method === 'POST' && parts[3] === 'tasks' && parts.length === 4) {
      const title = clean(body.title, 140);
      if (!title) return sendJson(res, 400, { error: 'Write the honey-do first.' });
      const urgency = ['Whenever', 'Soon', 'Urgent'].includes(body.urgency) ? body.urgency : 'Whenever';
      const task = {
        id: id(),
        title,
        notes: clean(body.notes, 500),
        urgency,
        dueDate: /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate || '') ? body.dueDate : '',
        reward: clean(body.reward, 80),
        rewardStatus: clean(body.reward, 80) ? 'promised' : '', // promised -> owed -> paid
        askedBy: member.id,
        askedByName: member.name,
        assignedTo: partner ? partner.id : '',
        status: 'open', // open -> done
        createdAt: now(),
        doneAt: '',
        doneByName: '',
        nudges: 0,
        lastNudgedAt: '',
      };
      list.tasks.unshift(task);
      addEvent(list, 'task_added', member.id,
        partner
          ? `${member.name} put it on your list, honey: "${title}"`
          : `${member.name} added: "${title}"`);
      save();
      sendPush(list, member.id, 'New honey-do', `${member.name}: ${title}${task.reward ? ` (reward: ${task.reward})` : ''}`);
      return sendJson(res, 201, { task, list: publicList(list) });
    }

    // /api/lists/:code/tasks/:taskId/:action
    if (parts[3] === 'tasks' && parts[4] && parts[5]) {
      const task = list.tasks.find((t) => t.id === parts[4]);
      if (!task) return sendJson(res, 404, { error: 'That task is gone.' });
      const action = parts[5];

      if (req.method === 'POST' && action === 'done') {
        if (task.status !== 'done') {
          task.status = 'done';
          task.doneAt = now();
          task.doneByName = member.name;
          if (task.reward) task.rewardStatus = 'owed';
          addEvent(list, 'task_done', member.id,
            task.reward
              ? `Done! ${member.name} finished "${task.title}" — reward earned: ${task.reward}. Time to pay up!`
              : `Done and dusted! ${member.name} finished "${task.title}".`);
          save();
          sendPush(list, member.id, 'Done and dusted!',
            `${member.name} finished "${task.title}"${task.reward ? ` — reward earned: ${task.reward}. Time to pay up!` : ''}`);
        }
        return sendJson(res, 200, { task, list: publicList(list) });
      }

      if (req.method === 'POST' && action === 'reopen') {
        task.status = 'open';
        task.doneAt = '';
        task.doneByName = '';
        if (task.reward) task.rewardStatus = 'promised';
        addEvent(list, 'task_reopened', member.id, `${member.name} reopened "${task.title}".`);
        save();
        return sendJson(res, 200, { task, list: publicList(list) });
      }

      if (req.method === 'POST' && action === 'nudge') {
        task.nudges += 1;
        task.lastNudgedAt = now();
        addEvent(list, 'nudge', member.id,
          `${member.name} sent a gentle nudge about "${task.title}".`);
        save();
        sendPush(list, member.id, 'Gentle nudge', `${member.name} is nudging about "${task.title}".`);
        return sendJson(res, 200, { task, list: publicList(list) });
      }

      if (req.method === 'POST' && action === 'reward-paid') {
        if (task.reward) {
          task.rewardStatus = 'paid';
          addEvent(list, 'reward_paid', member.id,
            `${member.name} paid up the reward for "${task.title}": ${task.reward}.`);
          save();
          sendPush(list, member.id, 'Reward paid up',
            `${member.name} paid up: ${task.reward} for "${task.title}".`);
        }
        return sendJson(res, 200, { task, list: publicList(list) });
      }

      if (req.method === 'POST' && action === 'remove') {
        list.tasks = list.tasks.filter((t) => t.id !== task.id);
        addEvent(list, 'task_removed', member.id, `${member.name} removed "${task.title}".`);
        save();
        return sendJson(res, 200, { list: publicList(list) });
      }
    }

    // POST /api/lists/:code/push-subscribe  { memberId, subscription }
    if (req.method === 'POST' && parts[3] === 'push-subscribe') {
      if (!webpush) return sendJson(res, 200, { ok: false, pushEnabled: false });
      const sub = body.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !sub.keys) {
        return sendJson(res, 400, { error: 'Bad subscription.' });
      }
      member.pushSubs = member.pushSubs || [];
      if (!member.pushSubs.some((s) => s.endpoint === sub.endpoint)) {
        member.pushSubs.push(sub);
        save();
      }
      return sendJson(res, 200, { ok: true, pushEnabled: true });
    }
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      const parts = pathname.split('/').filter(Boolean);
      return await handleApi(req, res, parts, url.searchParams);
    }
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
    return serveStatic(req, res, pathname);
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { error: 'Something went wrong on the server.' });
  }
});

server.listen(PORT, () => {
  console.log(`Honey-Do List running at http://localhost:${PORT}`);
});
