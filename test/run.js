'use strict';

/**
 * Test offline cho phần parse + phân loại (không gọi mạng).
 * Chạy: node test/run.js
 */

const assert = require('assert');
const {
  parseInput,
  splitTargets,
  extractSignals,
  classify,
  formatDetail,
  formatSummary,
  STATUS_META,
} = require('../index.js');

let pass = 0;
let fail = 0;

function t(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    pass++;
  } catch (e) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${e.message}`);
    fail++;
  }
}

function probe(html, status, finalUrl) {
  return {
    url: finalUrl || 'https://www.facebook.com/x',
    finalUrl: finalUrl || 'https://www.facebook.com/x',
    status: status === undefined ? 200 : status,
    html,
    error: null,
  };
}

function statusOf(html, st, url) {
  const pr = probe(html, st, url);
  return classify([pr], { type: 'username', value: 'x' }).status;
}

/* ------------------------- 1. PARSER ------------------------- */
console.log('\n[1] parseInput');

const cases = [
  ['100012345678901', 'uid', '100012345678901'],
  ['uid:100012345678901', 'uid', '100012345678901'],
  ['https://www.facebook.com/profile.php?id=100012345678901', 'uid', '100012345678901'],
  ['https://m.facebook.com/profile.php?id=100012345678901&ref=x', 'uid', '100012345678901'],
  ['https://facebook.com/people/Nguyen-Van-A/100012345678901/', 'uid', '100012345678901'],
  ['zuck', 'username', 'zuck'],
  ['@Zuck', 'username', 'zuck'],
  ['https://www.facebook.com/zuck', 'username', 'zuck'],
  ['https://facebook.com/zuck/?locale=vi_VN', 'username', 'zuck'],
  ['facebook.com/zuck', 'username', 'zuck'],
  ['https://www.facebook.com/share/1AbCdEfGh/', 'share', 'share/1AbCdEfGh'],
];

for (const [input, type, value] of cases) {
  t(`"${input}" -> ${type}:${value}`, () => {
    const r = parseInput(input);
    assert.ok(r, 'trả về null');
    assert.strictEqual(r.type, type);
    assert.strictEqual(r.value, value);
  });
}

t('link login bị loại', () => assert.strictEqual(parseInput('https://facebook.com/login'), null));
t('rác bị loại', () => assert.strictEqual(parseInput('hello world !!!'), null));
t('groups bị loại', () => assert.strictEqual(parseInput('https://facebook.com/groups/123'), null));
t('chuỗi rỗng bị loại', () => assert.strictEqual(parseInput(''), null));

/* ------------------------- 2. SPLIT ------------------------- */
console.log('\n[2] splitTargets');
t('tách nhiều dòng', () => {
  const a = splitTargets('100012345678901\nzuck\nhttps://facebook.com/abc');
  assert.strictEqual(a.length, 3);
});
t('tách bằng phẩy', () => {
  const a = splitTargets('100012345678901, zuck');
  assert.strictEqual(a.length, 2);
});

/* ------------------------- 3. CLASSIFY ------------------------- */
console.log('\n[3] classify các dạng');

const FIXTURE_LIVE = `<!DOCTYPE html><html><head>
<title>Nguyen Van A | Facebook</title>
<meta property="og:title" content="Nguyen Van A">
<meta property="og:url" content="https://www.facebook.com/nguyenvana/">
<meta property="og:image" content="https://scontent.xx.fbcdn.net/v/t1.30497-1/avatar.jpg">
<script>{"userID":"100012345678901","userVanity":"nguyenvana"}</script>
</head><body>...</body></html>`;

const FIXTURE_CONTENT = `<!DOCTYPE html><html><head>
<title>Facebook</title>
<meta property="og:title" content="Facebook">
</head><body>
<div>This content isn't available right now</div>
</body></html>`;

const FIXTURE_CONTENT_VI = `<!DOCTYPE html><html><head><title>Facebook</title></head><body>
<div>Nội dung này hiện không hiển thị</div>
</body></html>`;

const FIXTURE_LOGIN = `<!DOCTYPE html><html><head>
<title>Log in to Facebook</title>
<meta property="og:title" content="Log in to Facebook">
</head><body><form id="login_form" action="/login/"><input name="email"></form></body></html>`;

const FIXTURE_282 = `<html><body><script>{"error_code":282,"errorSummary":"Error","errorDescription":"We can't show this content"}</script></body></html>`;

const FIXTURE_956 = `<html><body>{"error_code": 956}</body></html>`;

const FIXTURE_DISABLED = `<html><head><title>Facebook</title></head><body>
<h1>Tài khoản của bạn đã bị vô hiệu hóa</h1>
</body></html>`;

const FIXTURE_SUSPENDED = `<html><head><title>Facebook</title></head><body>
<p>We suspended your account</p>
</body></html>`;

const FIXTURE_CHECKPOINT = `<html><head><title>Xác nhận danh tính của bạn</title></head><body>
<p>Chúng tôi cần xác nhận danh tính của bạn để bảo vệ tài khoản.</p>
</body></html>`;

const FIXTURE_404 = `<html><head><title>Facebook</title></head><body>
<p>This page isn't available. The link you followed may be broken, or the page may have been removed.</p>
</body></html>`;

const FIXTURE_MEMORIAL = `<!DOCTYPE html><html><head>
<title>Tưởng nhớ Nguyen Van B | Facebook</title>
<meta property="og:title" content="Tưởng nhớ Nguyen Van B">
<meta property="og:url" content="https://www.facebook.com/nguyenvanb/">
<meta property="og:image" content="https://scontent.xx.fbcdn.net/v/x.jpg">
<script>{"userID":"100012345678902","memorialized":true}</script>
</head><body></body></html>`;

const FIXTURE_EMPTY = `<html><head><title>Facebook</title></head><body>nothing</body></html>`;

t('LIVE: profile bình thường', () => assert.strictEqual(statusOf(FIXTURE_LIVE), 'LIVE'));
t('DIE_CONTENT: "content isn\'t available"', () =>
  assert.strictEqual(statusOf(FIXTURE_CONTENT), 'DIE_CONTENT'));
t('DIE_CONTENT: tiếng Việt "không hiển thị"', () =>
  assert.strictEqual(statusOf(FIXTURE_CONTENT_VI), 'DIE_CONTENT'));
t('LOGIN_WALL: trang login không bị nhận nhầm là LIVE', () =>
  assert.strictEqual(statusOf(FIXTURE_LOGIN), 'LOGIN_WALL'));
t('DIE_282', () => assert.strictEqual(statusOf(FIXTURE_282), 'DIE_282'));
t('DIE_956', () => assert.strictEqual(statusOf(FIXTURE_956), 'DIE_956'));
t('DIE_DISABLED (VN)', () => assert.strictEqual(statusOf(FIXTURE_DISABLED), 'DIE_DISABLED'));
t('DIE_SUSPENDED (EN)', () => assert.strictEqual(statusOf(FIXTURE_SUSPENDED), 'DIE_SUSPENDED'));
t('FAQ: checkpoint', () => assert.strictEqual(statusOf(FIXTURE_CHECKPOINT), 'FAQ'));
t('DIE_404: page isn\'t available', () => assert.strictEqual(statusOf(FIXTURE_404), 'DIE_404'));
t('LIVE_MEMORIAL: tưởng nhớ', () =>
  assert.strictEqual(statusOf(FIXTURE_MEMORIAL), 'LIVE_MEMORIAL'));
t('UNKNOWN: trang rỗng không kết luận bừa', () =>
  assert.strictEqual(statusOf(FIXTURE_EMPTY), 'UNKNOWN'));
t('RATE_LIMIT: 429', () => assert.strictEqual(statusOf('', 429), 'RATE_LIMIT'));
t('NET_ERROR: không kết nối được', () => {
  const r = classify(
    [{ url: 'x', finalUrl: 'x', status: 0, html: '', error: 'ETIMEDOUT' }],
    { type: 'uid', value: '1' }
  );
  assert.strictEqual(r.status, 'NET_ERROR');
});

/* ------------------------- 4. CHỐNG FALSE POSITIVE ------------------------- */
console.log('\n[4] chống false positive');

t('trang login có og:title="Facebook" không thành LIVE', () => {
  const s = extractSignals(probe(FIXTURE_LOGIN));
  assert.strictEqual(s.liveTitle, false);
});
t('profile thật có liveScore >= 3', () => {
  const s = extractSignals(probe(FIXTURE_LIVE));
  assert.ok(s.liveScore >= 3, `liveScore=${s.liveScore}`);
});
t('HTML có "checkpoint" trong URL bị bắt là checkpoint', () => {
  const s = extractSignals(
    probe('<html><title>FB</title></html>', 200, 'https://www.facebook.com/checkpoint/123')
  );
  assert.strictEqual(s.checkpoint, true);
});
t('chữ "282" lẻ trong nội dung không bị nhận nhầm là error 282', () => {
  const s = extractSignals(probe('<html><body>Acc này có 282 bạn bè</body></html>'));
  assert.strictEqual(s.die282, false);
});

/* ------------------------- 5. FORMAT ------------------------- */
console.log('\n[5] format');

t('formatDetail có trạng thái + evidence', () => {
  const r = classify([probe(FIXTURE_LIVE)], { type: 'username', value: 'zuck' });
  r.url = 'https://www.facebook.com/zuck';
  const txt = formatDetail('zuck', r);
  assert.ok(txt.includes('Nguyen Van A'));
  assert.ok(txt.includes('LIVE'));
});
t('formatSummary đếm đúng live/die', () => {
  const rs = [
    classify([probe(FIXTURE_LIVE)], { type: 'uid', value: '1' }),
    classify([probe(FIXTURE_282)], { type: 'uid', value: '2' }),
    classify([probe(FIXTURE_EMPTY)], { type: 'uid', value: '3' }),
  ];
  rs.forEach((r, i) => (r.target = { type: 'uid', value: String(i + 1) }));
  const { head } = formatSummary(rs);
  assert.ok(head.includes('LIVE: <b>1</b>'), 'live count sai');
  assert.ok(head.includes('DIE: <b>1</b>'), 'die count sai');
  assert.ok(head.includes('Không xác định: <b>1</b>'), 'unknown count sai');
});
t('mọi status đều có meta', () => {
  for (const k of Object.keys(STATUS_META)) {
    assert.ok(STATUS_META[k].icon && STATUS_META[k].label);
  }
});

/* ------------------------- KẾT QUẢ ------------------------- */
console.log('\n────────────────────────────');
console.log(`Tổng: ${pass + fail} | ✅ ${pass} | ❌ ${fail}`);
process.exit(fail ? 1 : 0);
