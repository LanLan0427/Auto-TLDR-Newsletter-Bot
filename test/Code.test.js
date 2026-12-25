// 本機測試：用 mock 取代 Google Apps Script 服務，不會連到真實的 Gmail、Gemini 或 Discord。
// 執行：node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const WEBHOOK = 'https://discord.test/webhook';
const PROPS = { GEMINI_API_KEY: 'fake-key', DISCORD_WEBHOOK_URL: WEBHOOK };

const res = (status, body, headers = {}) => ({
  getResponseCode: () => status,
  getHeaders: () => headers,
  getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const summary = (text, finishReason = 'STOP') =>
  res(200, { candidates: [{ content: { parts: [{ text }] }, finishReason }] });
const OK = res(200, { id: '1' });

function mail(subject, { unread = true, from = 'TLDR AI <dan@tldrnewsletter.com>' } = {}) {
  return {
    unread,
    getSubject: () => subject,
    getPlainBody: () => 'body of ' + subject,
    getFrom: () => from,
    isUnread() { return this.unread; },
    markRead() { this.unread = false; },
  };
}

// gemini / discord：回應、會丟錯的函式，或依序使用的陣列
function run({ threads, gemini = summary('摘要'), discord = OK, props = PROPS }) {
  const calls = { gemini: [], discord: [], sleeps: [], logs: [] };
  const next = (reply, n) => {
    const r = Array.isArray(reply) ? reply[Math.min(n, reply.length - 1)] : reply;
    return typeof r === 'function' ? r() : r;
  };
  const log = (...args) => calls.logs.push(args.join(' '));
  const context = vm.createContext({
    console: { log, warn: log, error: log },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    GmailApp: {
      search: (query, start, max) => threads
        .filter(t => t.some(m => m.unread)).slice(start, start + max)
        .map(t => ({ getMessages: () => t })),
    },
    UrlFetchApp: {
      fetch(url, options) {
        const kind = url.startsWith('https://generativelanguage.googleapis.com/') ? 'gemini' : 'discord';
        if (kind === 'discord') assert.ok(url.startsWith(WEBHOOK), 'unexpected URL ' + url);
        calls[kind].push({ url, options, body: JSON.parse(options.payload) });
        const r = next(kind === 'gemini' ? gemini : discord, calls[kind].length - 1);
        // 跟真實的 UrlFetchApp 一樣：沒開 muteHttpExceptions 時，錯誤狀態碼會丟例外
        if (r.getResponseCode() >= 400 && !options.muteHttpExceptions) throw new Error('HTTP error');
        return r;
      },
    },
    Utilities: { formatDate: () => '2026/01/01', sleep: ms => calls.sleeps.push(ms) },
    Session: { getScriptTimeZone: () => 'Asia/Taipei' },
  });
  vm.runInContext(source, context);
  context.processAllTLDREmails();
  return calls;
}

test('成功：發送後標已讀，金鑰只放在 header', () => {
  const m = mail('A');
  const c = run({ threads: [[m]] });
  assert.equal(m.unread, false);
  assert.match(c.gemini[0].url, /\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(c.gemini[0].options.headers['x-goog-api-key'], 'fake-key');
  assert.ok(!c.gemini[0].url.includes('fake-key'));
  assert.equal(c.discord[0].url, WEBHOOK + '?wait=true');
  const [embed] = c.discord[0].body.embeds;
  assert.equal(embed.description, '摘要');
  assert.match(embed.title, /人工智慧/);
  assert.ok(embed.footer && embed.timestamp);
});

test('GEMINI_MODEL 可覆蓋模型；webhook 已有參數時用 & 串接', () => {
  const c = run({
    threads: [[mail('A')]],
    props: { ...PROPS, GEMINI_MODEL: 'other-model', DISCORD_WEBHOOK_URL: WEBHOOK + '?thread_id=9' },
  });
  assert.match(c.gemini[0].url, /\/models\/other-model:/);
  assert.equal(c.discord[0].url, WEBHOOK + '?thread_id=9&wait=true');
});

test('缺少設定時丟出錯誤，不發任何請求', () => {
  assert.throws(() => run({ threads: [[mail('A')]], props: {} }), /GEMINI_API_KEY, DISCORD_WEBHOOK_URL/);
});

for (const [name, discord] of [
  ['HTTP 400', res(400, 'bad')],
  ['HTTP 500', res(500, 'oops')],
  ['連線例外', () => { throw new Error('Address unavailable: ' + WEBHOOK + '?wait=true'); }],
]) {
  test(`Discord ${name}：保留未讀並停止這一輪，紀錄不含 webhook`, () => {
    const mails = [mail('A'), mail('B')];
    const c = run({ threads: mails.map(m => [m]), discord });
    assert.deepEqual(mails.map(m => m.unread), [true, true]);
    assert.equal(c.gemini.length, 1);
    assert.ok(!c.logs.join('\n').includes(WEBHOOK));
  });
}

test('Discord 429：依 retry_after 等待後重試成功', () => {
  const m = mail('A');
  const c = run({ threads: [[m]], discord: [res(429, { retry_after: 1.5 }), OK] });
  assert.equal(m.unread, false);
  assert.equal(c.discord.length, 2);
  assert.equal(c.sleeps[0], 1500);
});

test('Cloudflare 限流 (error code: 1015，非 JSON)：等待後重試成功', () => {
  const m = mail('A');
  const c = run({ threads: [[m]], discord: [res(429, 'error code: 1015'), res(429, 'error code: 1015', { 'Retry-After': '7' }), OK] });
  assert.equal(m.unread, false);
  assert.deepEqual(c.sleeps.slice(0, 2), [10000, 7000]);
});

test('Discord 要求等超過 60 秒：不等待，保留未讀', () => {
  const m = mail('A');
  const c = run({ threads: [[m]], discord: res(429, 'error code: 1015', { 'Retry-After': '3600' }) });
  assert.equal(m.unread, true);
  assert.equal(c.discord.length, 1);
  assert.match(c.logs.join('\n'), /HTTP 429\): error code: 1015/);
});

test('Discord 持續 429：重試兩次後放棄，保留未讀', () => {
  const m = mail('A');
  const c = run({ threads: [[m]], discord: res(429, { retry_after: 1 }) });
  assert.equal(m.unread, true);
  assert.equal(c.discord.length, 3);
});

test('失敗的信下次執行會補發', () => {
  const m = mail('A');
  run({ threads: [[m]], discord: res(500, '') });
  const c = run({ threads: [[m]] });
  assert.equal(c.discord.length, 1);
  assert.equal(m.unread, false);
});

for (const [name, bad] of [
  ['沒有 candidates', res(200, { promptFeedback: { blockReason: 'SAFETY' } })],
  ['空的 candidates', res(200, { candidates: [] })],
  ['candidate 沒有 content', res(200, { candidates: [{ finishReason: 'SAFETY' }] })],
  ['中途被擋的部分內容', summary('一半', 'SAFETY')],
  ['HTTP 429', res(429, { error: { message: 'quota' } })],
  ['非 JSON 回應', res(200, '<html>')],
  ['連線例外', () => { throw new Error('timeout'); }],
]) {
  test(`Gemini ${name}：該封保留未讀，下一封照常處理`, () => {
    const a = mail('A'), b = mail('B');
    const c = run({ threads: [[a], [b]], gemini: [bad, summary('B 摘要')] });
    assert.equal(a.unread, true);
    assert.equal(b.unread, false);
    assert.equal(c.discord.length, 1);
    assert.equal(c.discord[0].body.embeds[0].description, 'B 摘要');
  });
}

test('多個 parts 會合併，並略過 thought', () => {
  const parts = [{ text: '想法', thought: true }, { text: '前' }, { text: '後' }];
  const c = run({ threads: [[mail('A')]], gemini: res(200, { candidates: [{ content: { parts } }] }) });
  assert.equal(c.discord[0].body.embeds[0].description, '前後');
});

test('同一 thread：每封未讀 TLDR 都處理，已讀與其他寄件者不動', () => {
  const read = mail('old', { unread: false });
  const u1 = mail('U1'), u2 = mail('U2');
  const other = mail('reply', { from: 'friend@example.com' });
  const c = run({ threads: [[read, u1, other, u2]] });
  const prompts = c.gemini.map(g => g.body.contents[0].parts[0].text);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0].includes('body of U1') && prompts[1].includes('body of U2'));
  assert.deepEqual([u1.unread, u2.unread, other.unread], [false, false, true]);
});

test('每次最多發送 3 封、嘗試 6 封', () => {
  const mails = Array.from({ length: 10 }, (_, i) => mail('M' + i));
  assert.equal(run({ threads: mails.map(m => [m]) }).discord.length, 3);
  assert.equal(mails.filter(m => m.unread).length, 7);
  assert.equal(run({ threads: mails.map(m => [m]), gemini: res(500, '') }).gemini.length, 6);
});

for (const [name, text] of [
  ['剛好 4096', 'x'.repeat(4096)],
  ['4097', 'x'.repeat(4097)],
  ['多行 5000', ('* 重點 [連結](https://example.com)\n').repeat(200).slice(0, 5000)],
  ['超長 20000', '字'.repeat(20000)],
  ['emoji 跨越切點', 'x' + '🚨'.repeat(4000)],
]) {
  test(`Discord 長度上限：${name}`, () => {
    const c = run({ threads: [[mail('A')]], gemini: summary(text) });
    assert.equal(c.discord.length, 1);
    const embeds = c.discord[0].body.embeds;
    const total = embeds.reduce((n, e) =>
      n + (e.title || '').length + e.description.length + (e.footer ? e.footer.text.length : 0), 0);
    assert.ok(total <= 6000, 'total ' + total);
    for (const e of embeds) {
      assert.ok(e.description.length > 0 && e.description.length <= 4096);
      assert.ok(e.description.isWellFormed(), 'emoji 被切斷');
    }
    const sent = embeds.map(e => e.description).join('');
    if (text.length > 5700) assert.match(sent, /已截斷/);
    else assert.equal(sent.replace(/\s/g, ''), text.replace(/\s/g, ''));
  });
}
