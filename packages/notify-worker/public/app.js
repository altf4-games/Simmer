/* global document, window, navigator, localStorage, fetch, atob, Notification */
// Opt-in flow. The permission prompt must come from a button press (required on iOS).
const $ = (id) => document.getElementById(id);
const status = (t) => ($('status').textContent = t);
const KEY = 'simmer-topic';

const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
const standalone =
  window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const supported =
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

if (isIos && !standalone) $('ios').hidden = false;
if (!supported) {
  $('enable').hidden = true;
  if (!(isIos && !standalone)) $('unsupported').hidden = false;
}

function b64ToBytes(b64) {
  const s = atob(
    b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4),
  );
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function showTopic(topic) {
  $('topic').textContent = topic;
  $('done').hidden = false;
  $('enable').hidden = true;
}

const saved = localStorage.getItem(KEY);
if (saved) showTopic(saved);

$('enable').addEventListener('click', async () => {
  try {
    status('Asking your browser…');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      status(
        'Notifications are blocked for this site. Allow them in the browser settings and try again.',
      );
      return;
    }
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const { publicKey } = await (await fetch('/api/vapid-public-key')).json();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64ToBytes(publicKey),
    });
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    localStorage.setItem(KEY, body.topic);
    showTopic(body.topic);
    status('');
  } catch (e) {
    status(`That did not work: ${e.message}`);
  }
});

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('topic').textContent);
  status('Copied.');
});

async function withTopic(path, body) {
  const topic = localStorage.getItem(KEY);
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${topic}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

$('test').addEventListener('click', async () => {
  const res = await withTopic('/api/send', {
    title: 'Simmer test',
    body: 'If you can read this, the morning message will reach you too.',
  });
  status(
    res.ok ? 'Sent. It can take a few seconds to arrive.' : `The relay answered ${res.status}.`,
  );
});

$('forget').addEventListener('click', async () => {
  await withTopic('/api/unregister');
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  if (sub) await sub.unsubscribe();
  localStorage.removeItem(KEY);
  $('done').hidden = true;
  $('enable').hidden = !supported;
  status('Deleted. Remove the SIMMER_PUSH_TOPIC secret from your repo too.');
});
