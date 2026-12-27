const $ = (id) => document.getElementById(id);
const API = '/api/matches/demo';
let lastSeq = 0;
let nextOver = null;
let retry = 500;

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
};
let session = store.get('session');

async function api(url, body) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (res.status === 401 && session) { setSession(null); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// textContent everywhere: chat text can never run as HTML.
function el(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function showScore(team, score, innings, target) {
  $('team').textContent = `${team} · innings ${innings}`;
  $('score').textContent = `${score.runs}/${score.wickets}`;
  $('overs').textContent = `(${score.overs} ov)`;
  $('meta').textContent = `Run rate ${score.runRate}${target ? ` · Target ${target}` : ''}`;
}

function addBall(b) {
  if (b.seq <= lastSeq) return; // already shown
  lastSeq = b.seq;
  showScore(b.battingTeam, b.score, b.innings, b.target);
  $('feedEmpty').hidden = true;
  const label = b.wicket ? 'W' : b.extra ? (b.extra === 'wide' ? 'Wd' : 'Nb') : String(b.runs);
  const item = document.createElement('li');
  item.append(el('span', label, `badge ${b.wicket ? 'w' : b.batRuns >= 4 ? 'b' : ''}`), el('span', `${b.over - 1}.${b.ball}  ${b.commentary}`));
  $('feed').prepend(item);
  while ($('feed').children.length > 60) $('feed').lastChild.remove();
  if (b.wicket || b.batRuns >= 4) $('announce').textContent = `${b.commentary} ${b.score.runs} for ${b.score.wickets}`;
  store.set('scorecard', { team: b.battingTeam, score: b.score, innings: b.innings, target: b.target });
}

function addChat(m) {
  if (document.querySelector(`[data-chat="${m.id}"]`)) return;
  const item = document.createElement('li');
  item.dataset.chat = m.id;
  item.append(el('strong', m.name), el('span', m.text));
  $('messages').append(item);
  $('chatEmpty').hidden = true;
  $('messages').scrollTop = $('messages').scrollHeight;
}

function showLeaders(rows) {
  $('boardEmpty').hidden = rows.length > 0;
  $('leaders').replaceChildren(...rows.map((r) => el('li', `${r.rank}. ${r.name}: ${r.points} pts`)));
}

function showSummary(s) {
  if (!s) return;
  $('summary').hidden = false;
  $('summaryTitle').textContent = `Innings summary · ${s.title}`;
  $('highlights').replaceChildren(...s.highlights.map((h) => el('li', h)));
}

async function refresh() {
  const match = await api(API);
  nextOver = match.nextOver;
  $('nextOver').textContent = `Predict runs in over ${nextOver.over}, innings ${nextOver.innings}. 10 points if right, 3 if one bucket off.`;
  showSummary(match.summary);
  return match;
}

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=demo&since=${lastSeq}`);
  ws.onopen = () => { $('conn').textContent = '● Live'; retry = 500; };
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.type === 'hello' && m.lastSeq < lastSeq) { lastSeq = 0; ws.close(); } // server restarted
    else if (m.type === 'ball') { addBall(m); if (m.overComplete || m.ball === 1) refresh().catch(() => {}); }
    else if (m.type === 'chat') addChat(m);
    else if (m.type === 'leaderboard') showLeaders(m.leaderboard);
    else if (m.type === 'summary') showSummary(m);
  };
  ws.onclose = () => {
    $('conn').textContent = 'Offline, reconnecting…';
    setTimeout(connect, retry + Math.random() * 500); // jitter avoids a reconnect stampede
    retry = Math.min(retry * 2, 8000);
  };
}

async function start() {
  const saved = store.get('scorecard');
  if (saved) showScore(saved.team, saved.score, saved.innings, saved.target);
  try {
    const match = await refresh();
    showScore(match.battingTeam, match.score, match.innings, match.target);
    lastSeq = Math.max(0, match.lastSeq - 30); // replay the recent balls into the feed
    (await api(`${API}/chat`)).messages.forEach(addChat);
    showLeaders((await api(`${API}/leaderboard`)).leaderboard);
  } catch {
    $('conn').textContent = saved ? 'Offline: last saved score' : 'Could not load the match. Check your network.';
  }
  connect();
}

function setSession(value) {
  session = value;
  store.set('session', value);
  $('authForm').hidden = Boolean(value);
  $('who').hidden = !value;
  if (value) $('whoName').textContent = `Signed in as ${value.user.name} (${value.user.role})`;
}

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mode = e.submitter?.value || 'login';
  try {
    setSession(await api(`/api/auth/${mode}`, { email: $('email').value, password: $('password').value, name: $('name').value }));
    $('authMsg').textContent = '';
  } catch (err) { $('authMsg').textContent = err.message; }
});
$('logout').onclick = () => setSession(null);

document.querySelectorAll('[data-tab]').forEach((button) => {
  button.onclick = () => document.querySelectorAll('[data-tab]').forEach((other) => {
    other.setAttribute('aria-pressed', String(other === button));
    $(`tab-${other.dataset.tab}`).hidden = other !== button;
  });
});

document.querySelectorAll('[data-bucket]').forEach((button) => {
  button.onclick = async () => {
    if (!session) { $('predictMsg').textContent = 'Log in first (form below).'; return; }
    try {
      await refresh();
      const { prediction } = await api(`${API}/predictions`, { ...nextOver, bucket: button.dataset.bucket });
      $('predictMsg').textContent = `Locked in ${prediction.bucket} for over ${prediction.over}.`;
    } catch (err) { $('predictMsg').textContent = err.message; }
  };
});

$('chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session) { $('chatMsg').textContent = 'Log in first (form below).'; return; }
  try {
    addChat((await api(`${API}/chat`, { text: $('chatText').value })).message);
    $('chatText').value = '';
    $('chatMsg').textContent = '';
  } catch (err) { $('chatMsg').textContent = err.message; }
});

async function ask() {
  $('answer').textContent = 'Checking the match data…';
  try { $('answer').textContent = (await api(`${API}/ask`, { question: $('question').value })).answer; }
  catch (err) { $('answer').textContent = err.message; }
}
$('askForm').addEventListener('submit', (e) => { e.preventDefault(); ask(); });

// Voice "Ask the match" (bonus): shown only where the browser supports speech.
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Speech) {
  $('mic').hidden = false;
  $('mic').onclick = () => {
    const listener = new Speech();
    listener.lang = 'en-IN';
    listener.onresult = async (e) => {
      $('question').value = e.results[0][0].transcript;
      await ask();
      window.speechSynthesis?.speak(new SpeechSynthesisUtterance($('answer').textContent));
    };
    listener.onerror = () => { $('answer').textContent = 'Could not hear you. Allow the microphone and try again.'; };
    $('answer').textContent = 'Listening…';
    listener.start();
  };
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
setSession(session);
start();
