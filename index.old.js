const { TelegramBot } = require('node-telegram-bot-api');
const axios = require('axios');

const BOT_TOKEN = process.env.BOT_TOKEN;

if (!BOT_TOKEN) {
  throw new Error('Chưa cấu hình BOT_TOKEN');
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });
// Header giả lập để tránh bị block
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
};

// ====== TIỆN ÍCH ======
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Chuẩn hoá input: UID / username / link facebook
 * Trả về { type: 'uid'|'username', value }
 */
function parseInput(text) {
  text = text.trim();

  // Link facebook
  const linkMatch = text.match(
    /(?:https?:\/\/)?(?:www\.|m\.|web\.)?facebook\.com\/([^\/\?\s]+)/i
  );
  if (linkMatch) {
    let slug = linkMatch[1];
    // link share kiểu /share/xxx hoặc profile.php?id=...
    if (/^profile\.php/i.test(slug)) {
      const idMatch = text.match(/[?&]id=(\d+)/);
      if (idMatch) return { type: 'uid', value: idMatch[1] };
    }
    if (/^\d+$/.test(slug)) return { type: 'uid', value: slug };
    return { type: 'username', value: slug };
  }

  // UID thuần số
  if (/^\d{5,20}$/.test(text)) return { type: 'uid', value: text };

  // Username
  if (/^[a-zA-Z0-9._-]{3,50}$/.test(text)) return { type: 'username', value: text };

  return null;
}

/**
 * Kiểm tra tài khoản Facebook.
 * Trả về: { status: 'LIVE'|'FAQ'|'DIE_282'|'DIE_956'|'UNKNOWN', evidence, url }
 */
async function checkFacebook(target) {
  const url =
    target.type === 'uid'
      ? `https://www.facebook.com/profile.php?id=${target.value}`
      : `https://www.facebook.com/${target.value}`;

  try {
    const res = await axios.get(url, {
      headers: HEADERS,
      timeout: 15000,
      maxRedirects: 5,
      validateStatus: () => true,
    });

    const html = typeof res.data === 'string' ? res.data : '';
    const status = res.status;

    // ===== PHÂN TÍCH BẰNG CHỨNG =====
    const evidence = [];
    if ([400, 403, 429].includes(status)) {
      return {
        status: 'UNKNOWN',
        evidence: [
          `Facebook từ chối truy cập: HTTP ${status}`,
          'Không đủ dữ liệu để xác định trạng thái tài khoản'
        ],
        url
      };
    }
    // 1) 282 / 956 — tài khoản bị khoá / không tồn tại (checkpoint)
    if (status === 282 || /error_code["']?\s*[:=]\s*["']?282/i.test(html)) {
      evidence.push('HTTP 282');
      return { status: 'DIE_282', evidence, url };
    }
    if (status === 956 || /error_code["']?\s*[:=]\s*["']?956/i.test(html)) {
      evidence.push('HTTP 956');
      return { status: 'DIE_956', evidence, url };
    }

    // 2) Trang không tồn tại / bị vô hiệu hoá
    if (
      /content isn['’]t available|This content isn['’]t available|Trang này không hiển thị|Nội dung này không hiển thị/i.test(
        html
      )
    ) {
      evidence.push('Facebook trả về nội dung không khả dụng');
      return { status: 'UNKNOWN', evidence, url };
    }
    // 3) FAQ — tài khoản bị hạn chế / cần xác minh / bảo mật
    if (
      /checkpoint|Xác nhận danh tính|confirm your identity|We need to confirm|security check|xác minh bảo mật/i.test(
        html
      )
    ) {
      evidence.push('Checkpoint / xác minh');
      return { status: 'FAQ', evidence, url };
    }

    // 4) LIVE — có dấu hiệu profile tồn tại
    const liveSignals = [
      /"userID"\s*:\s*"\d+"/,
      /profile_id["']?\s*[:=]\s*["']?\d+/i,
      /og:title/i,
      /<title>[^<]*Facebook/i,
    ];
    const liveHits = liveSignals.filter((r) => r.test(html)).length;

    if (status === 200 && liveHits >= 2) {
      evidence.push(`HTTP 200`, `Tín hiệu profile: ${liveHits}/4`);
      return { status: 'LIVE', evidence, url };
    }

    // 5) Không đủ bằng chứng
    evidence.push(`HTTP ${status}`, `Tín hiệu profile: ${liveHits}/4`);
    return { status: 'UNKNOWN', evidence, url };
  } catch (err) {
    return {
      status: 'UNKNOWN',
      evidence: [`Lỗi mạng: ${err.code || err.message}`],
      url,
    };
  }
}

// ====== FORMAT KẾT QUẢ ======
function formatResult(input, target, result) {
  const iconMap = {
    LIVE: '🟢 LIVE',
    FAQ: '🟡 FAQ',
    DIE_282: '🔴 DIE (282)',
    DIE_956: '🔴 DIE (956)',
    UNKNOWN: '⚪ CHƯA XÁC ĐỊNH',
  };
  const label = iconMap[result.status] || '⚪ CHƯA XÁC ĐỊNH';

  let msg = '';
  msg += `🔍 <b>KẾT QUẢ KIỂM TRA</b>\n`;
  msg += `──────────────────\n`;
  msg += `📥 Input: <code>${escapeHtml(input)}</code>\n`;
  msg += `🔗 URL: ${result.url}\n`;
  msg += `📊 Kết quả: <b>${label}</b>\n`;
  msg += `──────────────────\n`;
  msg += `🧾 Bằng chứng:\n`;
  result.evidence.forEach((e) => (msg += `• ${escapeHtml(e)}\n`));

  if (result.status === 'UNKNOWN') {
    msg += `\n⚠️ Thiếu bằng chứng rõ ràng — chưa thể kết luận.`;
  }
  return msg;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ====== HANDLERS ======
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    `🔍 <b>KIỂM TRA TÀI KHOẢN (CHECK DIE FAQ)</b>\n` +
      `──────────────────\n` +
      `👉 Gửi UID, username hoặc link Facebook (hỗ trợ link share hồ sơ).\n\n` +
      `📊 Ba nhóm kết quả: <b>282/956, FAQ, LIVE</b>.\n` +
      `ℹ️ Thiếu bằng chứng sẽ báo <b>chưa xác định</b>.\n\n` +
      `Ví dụ:\n` +
      `• <code>100012345678901</code>\n` +
      `• <code>zuck</code>\n` +
      `• <code>https://facebook.com/share/xxxx</code>`,
    { parse_mode: 'HTML' }
  );
});

bot.on('message', async (msg) => {
  const text = msg.text?.trim();
  if (!text || text.startsWith('/')) return;

  const target = parseInput(text);
  if (!target) {
    return bot.sendMessage(
      msg.chat.id,
      '❌ Không nhận diện được UID / username / link Facebook hợp lệ.'
    );
  }

  const waitMsg = await bot.sendMessage(msg.chat.id, '⏳ Đang kiểm tra...');

  try {
    const result = await checkFacebook(target);
    await sleep(500); // tránh spam
    await bot.editMessageText(formatResult(text, target, result), {
      chat_id: msg.chat.id,
      message_id: waitMsg.message_id,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  } catch (e) {
    await bot.editMessageText(`⚠️ Lỗi: ${e.message}`, {
      chat_id: msg.chat.id,
      message_id: waitMsg.message_id,
    });
  }
});

bot.on('polling_error', (e) => console.error('Polling error:', e.message));

console.log('🤖 Bot đang chạy...');