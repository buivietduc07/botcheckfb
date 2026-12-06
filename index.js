'use strict';
const axios = require('axios');
const TelegramBotModule = require('node-telegram-bot-api');
const TelegramBot = TelegramBotModule.TelegramBot || TelegramBotModule;

/* ============================== CONFIG ============================== */

function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : def;
}

const CONFIG = {
  token: process.env.BOT_TOKEN || '',
  cookie: (process.env.FB_COOKIE || '').trim(),
  timeout: num(process.env.REQUEST_TIMEOUT, 15000),
  retries: num(process.env.RETRIES, 1),
  concurrency: Math.min(num(process.env.CONCURRENCY, 3), 5),
  delayMs: num(process.env.REQUEST_DELAY, 800),
  maxBatch: num(process.env.MAX_BATCH, 30),
  mobileProbe: process.env.MOBILE_PROBE !== '0',
  desktopProbe: process.env.DESKTOP_PROBE !== '0',
};

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const BASE_HEADERS = {
  'User-Agent': UA_DESKTOP,
  'Accept':
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
};

/* ============================== HELPERS ============================== */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

function hasAny(haystack, needles) {
  for (const n of needles) {
    if (haystack.includes(n)) return true;
  }
  return false;
}

function hasFbErrorCode(html, code) {
  const source = decodeEntities(String(html || ''))
    .replace(/\\u0022/gi, '"')
    .replace(/\\u003a/gi, ':')
    .replace(/\\u003d/gi, '=')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');

  const n = String(code);

  const patterns = [
    new RegExp(`["']?error_code["']?\\s*[:=]\\s*["']?${n}["']?(?!\\d)`, 'i'),
    new RegExp(`["']?errorCode["']?\\s*[:=]\\s*["']?${n}["']?(?!\\d)`, 'i'),
    new RegExp(`[?&]error_code=${n}(?:[&#\\s"']|$)`, 'i'),
    new RegExp(`error_code\\\\?["']?\\s*:\\s*\\\\?["']?${n}(?!\\d)`, 'i'),
    new RegExp(`["']?error["']?\\s*[:=]\\s*["']?${n}["']?(?!\\d)`, 'i'),
    new RegExp(`["']?code["']?\\s*[:=]\\s*["']?${n}["']?(?!\\d)`, 'i'),
    new RegExp(`error\\s+${n}(?!\\d)`, 'i'),
  ];

  return patterns.some((pattern) => pattern.test(source));
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/* ============================== PARSER ============================== */

const RESERVED = new Set([
  '', 'login', 'login.php', 'checkpoint', 'help', 'policies', 'privacy', 'settings',
  'watch', 'gaming', 'marketplace', 'groups', 'events', 'photo', 'photos', 'story',
  'stories', 'reel', 'reels', 'permalink', 'permalink.php', 'home', 'friends',
  'notifications', 'messages', 'search', 'legal', 'ads', 'business', 'developers',
  'careers', 'jobs', 'pages', 'public', 'hashtag', 'share', 'sharer', 'sharer.php',
  'dialog', 'plugins', 'connect', 'rsrc.php', 'ajax', 'api', 'l.php', 'bookmarks',
  'fundraisers', 'memories', 'saved', 'recent', 'live', 'video', 'videos', 'gaming',
]);

function parseInput(raw) {
  if (!raw) return null;
  let text = String(raw)
    .replace(/[\u200b-\u200f\uFEFF]/g, '')
    .trim();

  if (!text) return null;

  text = text.replace(/^(uid|id|user|username)\s*[:=]\s*/i, '');
  text = text.replace(/^@+/, '');

  const urlMatch = text.match(
    /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(facebook\.com|fb\.com|fb\.me|fb\.watch)\/(\S*)$/i
  );

  let path = '';
  let query = '';

  if (urlMatch) {
    const rest = urlMatch[2];
    const qi = rest.indexOf('?');
    path = (qi >= 0 ? rest.slice(0, qi) : rest).replace(/^\/+|\/+$/g, '');
    query = qi >= 0 ? rest.slice(qi + 1) : '';
  } else if (/^\/?profile\.php/i.test(text)) {
    path = 'profile.php';
    const qi = text.indexOf('?');
    query = qi >= 0 ? text.slice(qi + 1) : '';
  } else if (/^\d{1,20}$/.test(text)) {
    return { type: 'uid', value: text, raw };
  } else if (/^[a-zA-Z0-9._-]{3,60}$/.test(text)) {
    if (RESERVED.has(text.toLowerCase())) return null;
    return { type: 'username', value: text.toLowerCase(), raw };
  } else {
    return null;
  }

  const idm = query.match(/(?:^|&)id=(\d{1,20})(?:&|$)/);
  if (idm && /^(profile\.php|people\/.*|.*)$/.test(path)) {
    return { type: 'uid', value: idm[1], raw };
  }

  const segs = path.split('/').filter(Boolean);
  if (!segs.length) return null;

  const first = segs[0].toLowerCase();

  if (first === 'share' || first === 'sharer' || first === 'sharer.php') {
    return { type: 'share', value: path, raw };
  }

  if (first === 'people' && segs.length >= 3 && /^\d{1,20}$/.test(segs[segs.length - 1])) {
    return { type: 'uid', value: segs[segs.length - 1], raw };
  }

  if (first === 'profile.php') {
    if (idm) return { type: 'uid', value: idm[1], raw };
    return null;
  }

  if (/^\d{1,20}$/.test(segs[0])) {
    return { type: 'uid', value: segs[0], raw };
  }

  const slug = segs[0];
  if (RESERVED.has(slug.toLowerCase())) return null;
  if (!/^[a-zA-Z0-9._-]{3,60}$/.test(slug)) return null;

  return { type: 'username', value: slug.toLowerCase(), raw };
}

function splitTargets(text) {
  return String(text)
    .split(/[\n\r,;|]+|\s{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/* ============================== FETCH ============================== */

async function fetchPage(url, ua, cookie, opts = {}) {
  const headers = { ...BASE_HEADERS, 'User-Agent': ua };
  if (cookie) headers.Cookie = cookie;

  const attempt = async (n) => {
    try {
      const res = await axios.get(url, {
        headers,
        timeout: CONFIG.timeout,
        maxRedirects: 5,
        validateStatus: () => true,
        responseType: 'text',
        decompress: true,
        maxContentLength: 8 * 1024 * 1024,
        transitional: { silentJSONParsing: true, forcedJSONParsing: false },
      });

      const finalUrl =
        (res.request && res.request.res && res.request.res.responseUrl) || url;

      return {
        url,
        finalUrl,
        status: res.status,
        html: typeof res.data === 'string' ? res.data : '',
        error: null,
      };
    } catch (err) {
      if (n > 0) {
        await sleep(1200);
        return attempt(n - 1);
      }
      return {
        url,
        finalUrl: url,
        status: 0,
        html: '',
        error: err.code || err.message || 'network error',
      };
    }
  };

  return attempt(opts.retries === undefined ? CONFIG.retries : opts.retries);
}

/* ============================== SIGNALS ============================== */

function metaContent(html, prop) {
  const esc = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reA = new RegExp(
    '<meta[^>]+(?:property|name)=["\']' + esc + '["\'][^>]*content=["\']([^"\']*)["\']',
    'i'
  );
  const reB = new RegExp(
    '<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + esc + '["\']',
    'i'
  );
  const m = html.match(reA) || html.match(reB);
  return m ? decodeEntities(m[1]).trim() : '';
}

function titleOf(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

/* ============================== STRICT UID CHECK ============================== */

function checkMobileStrict(html, uid) {
  if (!html) return { status: 'NO_DATA' };

  const m1 = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
  const m2 = html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:title["']/i);
  const ogTitle = decodeEntities((m1 && m1[1]) || (m2 && m2[1]) || '').trim();

  const hasDeepLink = uid ? html.includes(`fb://profile/${uid}`) : false;

  const hasCheckpoint = /checkpoint/i.test(html) ||
                        /confirm your identity|we need to confirm|xác minh danh tính/i.test(html);
  const hasDisabled  = /account has been disabled|tài khoản.*(vô hiệu|khóa)/i.test(html);
  const hasSuspended = /account has been suspended|tài khoản.*tạm ngưng/i.test(html);
  const has282 = hasFbErrorCode(html, 282);
  const has956 = hasFbErrorCode(html, 956);

  const badTitle = !ogTitle || /^(facebook|log in to facebook|đăng nhập facebook|facebook\s*[–-]\s*log)/i.test(ogTitle);

  return {
    ogTitle,
    hasDeepLink,
    hasCheckpoint,
    hasDisabled,
    hasSuspended,
    has282,
    has956,
    isLive: !badTitle && hasDeepLink,
    isDead: badTitle && !hasDeepLink,
  };
}

function extractSignals(probe) {
  const html = probe.html || '';
  const lower = html.toLowerCase();
  const finalUrl = String(probe.finalUrl || probe.url || '');
  const finalLower = finalUrl.toLowerCase();

  const ogTitle = metaContent(html, 'og:title');
  const ogUrl = metaContent(html, 'og:url');
  const ogImage = metaContent(html, 'og:image');
  const ogDesc = metaContent(html, 'og:description');
  const title = titleOf(html);

  const userId =
    (html.match(/"userID"\s*:\s*"(\d+)"/) || [])[1] ||
    (html.match(/"profile_id"\s*:\s*"?(\d+)"?/) || [])[1] ||
    (html.match(/"entity_id"\s*:\s*"?(\d+)"?/) || [])[1] ||
    '';
  const vanity = (html.match(/"userVanity"\s*:\s*"([^"]*)"/) || [])[1] || '';

  const die282 =
    hasFbErrorCode(html, 282) ||
    /"error"\s*:\s*282\b/.test(decodeEntities(html)) ||
    /"error_code"\s*:\s*282\b/.test(decodeEntities(html));

  const die956 =
    hasFbErrorCode(html, 956) ||
    /"error"\s*:\s*956\b/.test(decodeEntities(html)) ||
    /"error_code"\s*:\s*956\b/.test(decodeEntities(html));

  const sig = {
    httpStatus: probe.status,
    finalUrl,
    networkError: probe.error || null,
    html,

    // ---- die / khoá ----
    die282,
    die956,

    disabled: hasAny(lower, [
      'tài khoản của bạn đã bị vô hiệu',
      'tài khoản của bạn đã bị vô hiệu hoá',
      'tài khoản đã bị vô hiệu hóa',
      'tài khoản đã bị vô hiệu hoá',
      'your account has been disabled',
      'account has been disabled',
      'this account has been disabled',
    ]),

    suspended: hasAny(lower, [
      'đã bị tạm ngưng',
      'tài khoản của bạn đã bị khóa',
      'tài khoản của bạn đã bị khoá',
      'we suspended your account',
      'your account has been suspended',
      'account is temporarily locked',
      'tài khoản của bạn tạm thời bị khóa',
    ]),

    pageUnavailable: hasAny(lower, [
      "this page isn't available",
      'this page is not available',
      'trang này hiện không hiển thị',
      'trang này hiện không khả dụng',
      'trang này không khả dụng',
      'the link you followed may be broken',
      'liên kết bạn theo dõi có thể bị lỗi',
      'the page you requested cannot be displayed',
      'không tìm thấy trang',
      'page not found',
    ]),

    contentUnavailable: hasAny(lower, [
      "this content isn't available",
      'this content is not available',
      'this content isn’t available',
      'nội dung này hiện không hiển thị',
      'nội dung này hiện không có sẵn',
      'nội dung này không khả dụng',
      'nội dung này hiện không khả dụng',
      'profile_unavailable',
      'account_unavailable',
    ]),

    memorial:
      /"memorialized"\s*:\s*true/i.test(html) ||
      hasAny(lower, ['tưởng nhớ', 'in memory of', 'memorialized profile']),

    // ---- checkpoint / FAQ ----
    checkpoint:
      !die282 &&
      !die956 &&
      (
        /"checkpoint_required"\s*:\s*true/i.test(html) ||
        /\/checkpoint\//i.test(finalLower) ||
        hasAny(lower, [
          'xác nhận danh tính',
          'confirm your identity',
          'we need to confirm',
          'security check',
          'xác minh bảo mật',
          'chúng tôi cần xác nhận',
          'please confirm your identity',
        ])
      ),

    // ---- login wall ----
    loginWall:
      /id=["']?login_form/i.test(html) ||
      /\/login\/?\?/.test(finalLower) ||
      /\/login\/?$/.test(finalLower) ||
      /^(log in to facebook|log into facebook|đăng nhập facebook|facebook\s*[–-]\s*log in)/i.test(
        title
      ),

    // ---- live ----
    ogTitle,
    ogUrl,
    ogImage,
    ogDesc,
    title,
    userId,
    vanity,
  };

  const badTitles = new Set([
    '',
    'facebook',
    'log in to facebook',
    'log into facebook',
    'đăng nhập facebook',
    'facebook - log in or sign up',
  ]);

  sig.liveTitle =
    !!ogTitle &&
    !badTitles.has(ogTitle.toLowerCase()) &&
    !/^facebook\s*[–-]\s*log/i.test(ogTitle);

  sig.liveId = !!userId && userId !== '0';
  sig.liveUrl = /facebook\.com\//i.test(ogUrl) && !/login|checkpoint/i.test(ogUrl);

  sig.liveScore =
    (sig.liveTitle ? 2 : 0) +
    (sig.liveId ? 1 : 0) +
    (sig.liveUrl ? 1 : 0) +
    (ogImage && !/static\.xx\.fbcdn\.net\/rsrc\.php/i.test(ogImage) ? 1 : 0);

  return sig;
}

/* ============================== CLASSIFY ============================== */

const STATUS_META = {
  LIVE: { icon: '🟢', label: 'LIVE — acc còn sống', verdict: 'live' },
  LIVE_MEMORIAL: { icon: '🟠', label: 'LIVE (tưởng nhớ) — không dùng được', verdict: 'die' },
  FAQ: { icon: '🟡', label: 'FAQ — checkpoint / cần xác minh danh tính', verdict: 'die' },
  DIE_282: { icon: '🔴', label: 'DIE 282 — bị khoá quyền truy cập (error 282)', verdict: 'die' },
  DIE_956: { icon: '🔴', label: 'DIE 956 — error 956', verdict: 'die' },
  DIE_DISABLED: { icon: '🔴', label: 'DIE — tài khoản bị vô hiệu hoá', verdict: 'die' },
  DIE_SUSPENDED: { icon: '🔴', label: 'DIE — tài khoản bị tạm ngưng / khoá', verdict: 'die' },
  DIE_404: { icon: '🔴', label: 'DIE 404 — không tồn tại / link chết', verdict: 'die' },
  DIE_CONTENT: { icon: '🔴', label: 'DIE — nội dung không khả dụng (xoá hoặc bị chặn)', verdict: 'die' },
  RATE_LIMIT: { icon: '⚫', label: 'BỊ CHẶN TẠM (429) — thử lại sau', verdict: 'unknown' },
  LOGIN_WALL: { icon: '⚫', label: 'FB đòi đăng nhập — chưa đủ dữ liệu kết luận', verdict: 'unknown' },
  NET_ERROR: { icon: '⚫', label: 'Lỗi mạng — không kết nối được FB', verdict: 'unknown' },
  UNKNOWN: { icon: '⚪', label: 'CHƯA XÁC ĐỊNH — thiếu bằng chứng', verdict: 'unknown' },
};

function buildUrl(target) {
  if (target.type === 'uid') return `https://www.facebook.com/profile.php?id=${target.value}`;
  return `https://www.facebook.com/${target.value}`;
}

function probeList(target) {
  const list = [];

  if (CONFIG.mobileProbe) {
    const u =
      target.type === 'uid'
        ? `https://m.facebook.com/profile.php?id=${target.value}`
        : `https://m.facebook.com/${target.value}`;

    list.push({ url: u, ua: UA_MOBILE });
  }

  if (CONFIG.desktopProbe) {
    const u =
      target.type === 'uid'
        ? `https://www.facebook.com/profile.php?id=${target.value}&locale=en_US`
        : `https://www.facebook.com/${target.value}/?locale=en_US`;

    list.push({ url: u, ua: UA_DESKTOP });
  }

  return list;
}

function classify(probes, target) {
  const sigs = probes.map(extractSignals);
  const evidence = [];

  // ✅ ƯU TIÊN TUYỆT ĐỐI 282/956 trước mọi thứ (kể cả checkpoint / FAQ)
  const p282 = sigs.find((s) => s.die282);
  if (p282) {
    return {
      status: 'DIE_282',
      evidence: ['Facebook trả error_code 282 (bị khoá quyền truy cập)'],
      probes: sigs,
      target,
    };
  }

  const p956 = sigs.find((s) => s.die956);
  if (p956) {
    return {
      status: 'DIE_956',
      evidence: ['Facebook trả error_code 956'],
      probes: sigs,
      target,
    };
  }

  // 🔥 STRICT CHECK mobile — dùng URL GỐC (s.url) thay vì finalUrl
  if (target && target.type === 'uid') {
    const mobileSig = sigs.find(
      (s) => s.html &&
        (/^https?:\/\/m\.facebook\.com\//i.test(s.url || '') ||
         /^https?:\/\/m\.facebook\.com\//i.test(s.finalUrl || ''))
    );

    if (mobileSig) {
      const strict = checkMobileStrict(mobileSig.html, target.value);

      if (strict.has282) {
        return { status: 'DIE_282',
          evidence: ['error_code 282 (bị khoá quyền truy cập)'],
          probes: sigs, target };
      }
      if (strict.has956) {
        return { status: 'DIE_956',
          evidence: ['Mobile check: error_code 956'],
          probes: sigs, target };
      }
      if (strict.hasDisabled) {
        return { status: 'DIE_DISABLED',
          evidence: ['tài khoản bị vô hiệu hoá'],
          probes: sigs, target };
      }
      if (strict.hasSuspended) {
        return { status: 'DIE_SUSPENDED',
          evidence: ['tài khoản bị tạm ngưng'],
          probes: sigs, target };
      }
      if (strict.hasCheckpoint) {
        return { status: 'FAQ',
          evidence: ['checkpoint / yêu cầu xác minh danh tính'],
          probes: sigs, target };
      }

      if (strict.isLive) {
        return {
          status: 'LIVE',
          evidence: [
            `Name "${strict.ogTitle}"`,
            `link fb://profile/${target.value}`,
          ],
          probes: sigs, target,
          name: strict.ogTitle,
          uid: target.value,
          avatar: mobileSig.ogImage || '',
        };
      }

      if (strict.isDead && mobileSig.httpStatus === 200) {
        return {
          status: 'DIE_404',
          evidence: [
            'Mobile check: không có og:title hợp lệ',
            `Mobile check: không có deep link fb://profile/${target.value}`,
          ],
          probes: sigs, target,
        };
      }
    }
  }

  if (!sigs.length) {
    return { status: 'UNKNOWN', evidence: ['Không có phản hồi'], probes: sigs, target };
  }

  const allNetError = sigs.every((s) => s.networkError && !s.html);
  if (allNetError) {
    return {
      status: 'NET_ERROR',
      evidence: sigs.map((s) => `Lỗi mạng: ${s.networkError}`),
      probes: sigs,
      target,
    };
  }

  const find = (fn) => sigs.find(fn);

  const pDisabled = find((s) => s.disabled);
  if (pDisabled) {
    return {
      status: 'DIE_DISABLED',
      evidence: ['Trang báo: tài khoản đã bị vô hiệu hoá (disabled)'],
      probes: sigs,
      target,
    };
  }

  const pSusp = find((s) => s.suspended);
  if (pSusp) {
    return {
      status: 'DIE_SUSPENDED',
      evidence: ['Trang báo: tài khoản bị tạm ngưng / tạm khoá'],
      probes: sigs,
      target,
    };
  }

  // LIVE — ưu tiên trước checkpoint
  const live = sigs
    .filter((s) => s.httpStatus === 200 && s.liveTitle && s.liveScore >= 3)
    .sort((a, b) => b.liveScore - a.liveScore)[0];

  if (live) {
    if (live.memorial) {
      return {
        status: 'LIVE_MEMORIAL',
        evidence: [`Tìm thấy profile (tưởng nhớ): ${live.ogTitle}`],
        probes: sigs,
        target,
        name: live.ogTitle,
        uid: live.userId,
        avatar: live.ogImage || '',
      };
    }
    const ev = [`Name "${live.ogTitle}"`, `og:url = ${live.ogUrl || '(none)'}`];
    if (live.userId) ev.push(`userID = ${live.userId}`);
    if (live.vanity) ev.push(`vanity = ${live.vanity}`);
    return {
      status: 'LIVE',
      evidence: ev,
      probes: sigs,
      target,
      name: live.ogTitle,
      uid: live.userId,
      vanity: live.vanity,
      avatar: live.ogImage || '',
    };
  }

  // Checkpoint / FAQ
  const pCp = find((s) => s.checkpoint);
  if (pCp) {
    return {
      status: 'FAQ',
      evidence: ['Trang yêu cầu xác minh danh tính / checkpoint'],
      probes: sigs,
      target,
    };
  }

  const p404 = find((s) => s.pageUnavailable);
  if (p404) {
    return {
      status: 'DIE_404',
      evidence: ['Facebook: trang không tồn tại / link đã chết'],
      probes: sigs,
      target,
    };
  }

  const pContent = find((s) => s.contentUnavailable);
  if (pContent) {
    return {
      status: 'DIE_CONTENT',
      evidence: ['Facebook: "nội dung này hiện không hiển thị" (đã xoá / bị khoá / chặn xem)'],
      probes: sigs,
      target,
    };
  }

  if (sigs.every((s) => s.httpStatus === 429)) {
    return {
      status: 'RATE_LIMIT',
      evidence: ['Facebook trả 429 — IP đang bị giới hạn tốc độ, thử lại sau 1–2 phút'],
      probes: sigs,
      target,
    };
  }

  const pLogin = find((s) => s.loginWall);
  if (pLogin) {
    return {
      status: 'LOGIN_WALL',
      evidence: [
        'Facebook trả trang đăng nhập thay vì nội dung',
        'Không có cookie → không đọc được trạng thái thật của acc',
      ],
      probes: sigs,
      target,
    };
  }

  sigs.forEach((s) => {
    if (s.httpStatus) evidence.push(`HTTP ${s.httpStatus}${s.finalUrl ? ' — ' + s.finalUrl : ''}`);
  });
  return { status: 'UNKNOWN', evidence: evidence.length ? evidence : ['Thiếu bằng chứng'], probes: sigs, target };
}

/* ============================== CHECK ============================== */

async function resolveShareLink(target, cookie) {
  const path = String(target.value).replace(/^\/+/, '');

  const urls = [
    `https://www.facebook.com/${path}`,
    `https://m.facebook.com/${path}`,
  ];

  for (const url of urls) {
    const r = await fetchPage(url, UA_MOBILE, cookie);

    const candidates = [
      r.finalUrl,
      metaContent(r.html || '', 'og:url'),
      r.html.match(/https?:\\?\/\\?\/(?:www\.|m\.)?facebook\.com\/[^"'<> ]+/i)?.[0]
    ].filter(Boolean);

    for (const candidate of candidates) {
      const parsed = parseInput(candidate);
      if (parsed && parsed.type !== 'share') {
        return parsed;
      }
    }
  }

  return null;
}

async function checkTarget(input, opts = {}) {
  const cookie = opts.cookie === undefined ? CONFIG.cookie : opts.cookie;
  let target = typeof input === 'string' ? parseInput(input) : input;
  if (!target) return { status: 'UNKNOWN', evidence: ['Input không hợp lệ'], probes: [] };

  if (target.type === 'share') {
    const resolved = await resolveShareLink(target, cookie);
    if (!resolved) {
      return {
        status: 'UNKNOWN',
        evidence: ['Không resolve được link share (FB chặn redirect)'],
        probes: [],
        target,
        url: buildUrl(target),
      };
    }
    target = resolved;
  }

  const probes = [];
  for (const p of probeList(target)) {
    const r = await fetchPage(p.url, p.ua, cookie);
    probes.push(r);
    const s = extractSignals(r);
    if (s.die282 || s.die956 || s.disabled || s.suspended || s.pageUnavailable) break;
    await sleep(CONFIG.delayMs);
  }

  const result = classify(probes, target);
  result.url = buildUrl(target);
  result.target = target;
  return result;
}

/* ============================== FORMAT ============================== */

function statusLine(status) {
  const m = STATUS_META[status] || STATUS_META.UNKNOWN;
  return `${m.icon} ${m.label}`;
}

function formatDetail(input, result) {
  const m = STATUS_META[result.status] || STATUS_META.UNKNOWN;
  let msg = '';
  msg += `🔍 <b>KẾT QUẢ KIỂM TRA</b>\n`;
  msg += `────────────────────\n`;
  msg += `📥 Input: <code>${escapeHtml(input)}</code>\n`;
  if (result.url) msg += `🔗 URL: ${escapeHtml(result.url)}\n`;
  if (result.name) msg += `👤 Tên: <b>${escapeHtml(result.name)}</b>\n`;
  if (result.uid) msg += `🆔 UID: <code>${escapeHtml(result.uid)}</code>\n`;
  msg += `📊 Trạng thái: <b>${m.icon} ${escapeHtml(m.label)}</b>\n`;
  msg += `────────────────────\n`;
  msg += `🧾 Thông tin:\n`;
  (result.evidence || []).forEach((e) => {
    msg += `• ${escapeHtml(e)}\n`;
  });

  if (result.status === 'LOGIN_WALL') {
    msg += `\n💡 Set cookie để check chính xác: <code>/setck c_user=...; xs=...</code>`;
  }
  if (result.status === 'UNKNOWN') {
    msg += `\n⚠️ Không đủ bằng chứng để kết luận sống/chết.`;
    msg += `\n💡 Gợi ý: set cookie qua /setck để tăng độ chính xác.`;
  }

  return msg;
}

function formatSummary(results) {
  const count = { live: 0, die: 0, unknown: 0 };
  const byStatus = {};
  for (const r of results) {
    const m = STATUS_META[r.status] || STATUS_META.UNKNOWN;
    count[m.verdict] = (count[m.verdict] || 0) + 1;
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  }

  let head = `📊 <b>KẾT QUẢ: ${results.length} acc</b>\n`;
  head += `────────────────────\n`;
  head += `🟢 LIVE: <b>${count.live}</b>\n`;
  head += `🔴 DIE: <b>${count.die}</b>\n`;
  head += `⚪ Không xác định: <b>${count.unknown}</b>\n`;

  const dieParts = Object.entries(byStatus)
    .filter(([s])
