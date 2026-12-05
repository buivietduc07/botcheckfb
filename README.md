# FB Check Bot — check acc Facebook sống / die (v2)

Bot Telegram kiểm tra trạng thái tài khoản Facebook và **phân loại nhiều dạng die**
(282, 956, disabled, suspended, 404, nội dung không khả dụng, checkpoint/FAQ, 429, login-wall).

---

## 1. Những gì đã sửa so với file cũ

| # | Lỗi trong file cũ | Hậu quả | Đã sửa |
|---|---|---|---|
| 1 | `const { TelegramBot } = require('node-telegram-bot-api')` | Package này export **chính class**, không có named export `TelegramBot` → biến là `undefined` → `new undefined()` → **bot không khởi động được** | Dùng `module.exports.TelegramBot \|\| module.exports`, chạy được cả 2 kiểu |
| 2 | LIVE khi có `<title>` + `og:title` | **Trang login cũng có 2 thứ đó** → mọi acc đều ra LIVE (false positive 100%) | Chặn title rác (`Facebook`, `Log in to Facebook`, `Đăng nhập Facebook`), cộng điểm theo `og:url` + `userID` + avatar thật, cần ≥ 3 điểm mới gọi LIVE |
| 3 | Chỉ tìm 4 chuỗi tiếng Anh | Page tiếng Việt, acc bị disabled/suspended, error 956 → không nhận ra | Bộ dấu hiệu 2 ngôn ngữ (VI + EN), 12 trạng thái |
| 4 | Chỉ 1 URL, 1 User-Agent | FB trả trang login là bó tay | 2 probe song song: desktop + mobile (`m.facebook.com`) |
| 5 | Không có cookie | IP server bị FB coi là lạ → đa số ra trang login | Hỗ trợ `FB_COOKIE` (env) và `/setck` theo từng chat |
| 6 | UID chỉ nhận 5–20 số | UID cũ của FB (3–4 số, vd `4` = Mark Zuckerberg) bị báo "không hợp lệ" | Nhận 1–20 số |
| 7 | Check 1 acc / 1 lần, không chờ, không retry | Gửi 20 acc = 20 tin nhắn, dễ bị FB chặn | Batch nhiều acc, concurrency 3, delay, retry, tự báo 429 |
| 8 | Không xuất file | Acc nhiều không đọc nổi | > 5 acc tự gửi file `.txt` |

---

## 2. Các trạng thái bot trả về

| Trạng thái | Ý nghĩa | Kết luận |
|---|---|---|
| 🟢 `LIVE` | Profile tồn tại, đọc được tên | Sống |
| 🟠 `LIVE_MEMORIAL` | Acc tưởng nhớ (chủ đã mất) | Không dùng được |
| 🟡 `FAQ` | Checkpoint / đòi xác minh danh tính | Die (dạng FAQ) |
| 🔴 `DIE_282` | `error_code 282` — không có quyền truy cập / bị khoá | Die |
| 🔴 `DIE_956` | `error_code 956` | Die |
| 🔴 `DIE_DISABLED` | "Tài khoản đã bị vô hiệu hoá" | Die |
| 🔴 `DIE_SUSPENDED` | Bị tạm ngưng / tạm khoá | Die |
| 🔴 `DIE_404` | Trang không tồn tại, link chết | Die |
| 🔴 `DIE_CONTENT` | "Nội dung này hiện không hiển thị" (xoá / khoá / chặn) | Die |
| ⚫ `RATE_LIMIT` | FB trả 429 — IP bị giới hạn tốc độ | Chưa kết luận, thử lại |
| ⚫ `LOGIN_WALL` | FB trả trang đăng nhập | Chưa kết luận |
| ⚫ `NET_ERROR` | Không kết nối được FB | Chưa kết luận |
| ⚪ `UNKNOWN` | Thiếu bằng chứng | Chưa kết luận |

Bot **không đoán bừa**: không đủ bằng chứng thì trả `UNKNOWN` / `LOGIN_WALL`, không gán LIVE/DIE.

---

## 3. Cài & chạy

```bash
npm install
BOT_TOKEN=123456:ABC... node index.js
```

Hoặc dùng file `.env` (copy `.env.example` → `.env`, điền token).

```bash
npm start
```

Yêu cầu: Node.js ≥ 18.

---

## 4. Cookie — phần quan trọng nhất

FB chặn IP datacenter. **Không có cookie, acc không public sẽ ra `LOGIN_WALL`** (đúng bản chất:
FB thật sự trả trang login, không phải bot lỗi).

Cách lấy:

1. Đăng nhập Facebook trên browser (nên dùng nick clone, không dùng nick chính).
2. `F12` → tab **Application** (Chrome) / **Storage** (Firefox) → **Cookies** → `https://www.facebook.com`.
3. Copy giá trị 2 cookie: `c_user` và `xs`.
4. Gửi cho bot:

```
/setck c_user=100012345678901; xs=AbCdEf123456%3Axyz...
```

Hoặc set cố định trong env:

```bash
FB_COOKIE="c_user=100012345678901; xs=AbCdEf123456%3Axyz..." node index.js
```

Lưu ý:
- Cookie lưu **trong RAM**, restart bot là mất, không ghi ra file.
- Dùng cookie là dùng tài khoản đó để request → **nên dùng nick clone**, đừng dùng nick chính.
- Cookie chết (bị logout) thì mọi kết quả sẽ quay về `LOGIN_WALL`.

---

## 5. Cách dùng bot

| Nhập | Kết quả |
|---|---|
| `100012345678901` | check theo UID |
| `zuck` hoặc `@zuck` | check theo username |
| `https://facebook.com/share/xxxx` | bot tự resolve link share rồi check |
| Nhiều dòng, mỗi dòng 1 acc | batch, có báo tiến độ + file kết quả |
| `/check zuck` | check có tiền tố lệnh |

Lệnh: `/start`, `/help`, `/check`, `/setck`, `/delck`, `/ck`.

Giới hạn batch mặc định 30 acc / lần (đổi bằng `MAX_BATCH`).

---

## 5b. Web UI — dùng trên browser, không cần Telegram

Cùng một bộ logic check, nhưng có giao diện web để dán danh sách acc và xem kết quả
theo thời gian thực (chạy song song 3 acc, kết quả hiện dần từng dòng).

```bash
npm install
npm run web
```

Mở: **http://localhost:3100**

Trên web có:
- Ô dán nhiều acc (tối đa `MAX_BATCH` = 30 / lần)
- Ô nhập cookie FB riêng — chỉ dùng cho request đó, **không ghi ra file**
- Thanh tiến độ, thống kê LIVE / DIE / Chưa rõ
- Copy kết quả hoặc tải file `.txt`

Biến môi trường riêng cho web:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | 3100 | cổng chạy web |
| `HOST` | 0.0.0.0 | địa chỉ bind |
| `WEB_CONCURRENCY` | 3 | số acc check song song (1–5) |
| `ACCESS_PASSWORD` | rỗng | đặt mật khẩu nếu mở web ra Internet |

Ví dụ:

```bash
PORT=8080 ACCESS_PASSWORD=matkhau123 FB_COOKIE="c_user=...; xs=..." npm run web
```

> Nếu đưa web lên server công khai thì **nhất định đặt `ACCESS_PASSWORD`**, không thì ai cũng
> dùng IP của bạn đi check FB, rất dễ bị 429 hoặc khóa IP.

---

## 6. Giới hạn thật (nói trước cho khỏi mất thời gian)

1. **Không có API chính thức** để check trạng thái acc. Mọi tool trên thị trường (kể cả tool bán)
   đều là đọc phản hồi HTML của FB rồi suy luận. Không có cách nào đúng 100%.
2. **Acc private / bị hạn chế** thì ngay cả có cookie cũng chỉ thấy "nội dung không hiển thị" —
   không phân biệt được "đã xoá" và "chủ acc chặn người lạ". Bot báo `DIE_CONTENT` kèm ghi chú.
3. **Không có cookie → tỉ lệ `LOGIN_WALL` rất cao.** Đây là giới hạn của FB, không phải bug.
4. **Check nhiều quá sẽ bị 429.** Bot có delay 800ms + concurrency 3; nếu vẫn 429 thì giảm
   `CONCURRENCY=1` và tăng `REQUEST_DELAY=2000`.
5. **Check không được "mở" acc.** Tool này chỉ đọc trạng thái công khai, không đăng nhập vào acc
   người khác, không vượt checkpoint.

---

## 7. Tuỳ chỉnh (env)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `BOT_TOKEN` | — | token bot (bắt buộc) |
| `FB_COOKIE` | rỗng | cookie mặc định cho mọi chat |
| `REQUEST_TIMEOUT` | 15000 | timeout mỗi request (ms) |
| `REQUEST_DELAY` | 800 | nghỉ giữa 2 request (ms) |
| `CONCURRENCY` | 3 | số acc check song song (max 5) |
| `MAX_BATCH` | 30 | số acc tối đa 1 lần gửi |
| `RETRIES` | 1 | số lần retry khi lỗi mạng |
| `DESKTOP_PROBE` / `MOBILE_PROBE` | 1 / 1 | bật/tắt từng nguồn probe |

---

## 8. Test

```bash
npm test
```

38 test offline: parse input, phân loại 12 trạng thái, chống false positive, format.
Không gọi mạng nên chạy được ở đâu cũng được.

---

## 9. Cấu trúc

```
index.js          # toàn bộ logic bot (parse + check + classify + telegram)
server.js         # web server (dùng lại index.js, không cần Telegram)
public/index.html # giao diện web
test/run.js       # test offline
.env.example      # mẫu cấu hình
index.old.js      # file gốc bạn gửi (để đối chiếu)
```

Chạy bot Telegram: `npm start` — Chạy web: `npm run web` — Test: `npm test`
