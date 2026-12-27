# 掃碼取號、叫號

客人掃 QR code 取號，工作人員用手機叫號。跑在 Cloudflare Workers（免費方案即可）。

| 網址 | 用途 |
| --- | --- |
| `/` | 客人取號、看進度 |
| `/admin` | 叫號後台（需要管理密碼） |
| `/poster` | 可列印的 QR code 海報 |

## 上線

需要一個 Cloudflare 帳號，以及裝了 Node.js 22 以上的電腦。在這個資料夾執行：

```sh
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put ADMIN_KEY   # 輸入自訂的管理密碼，請用長一點的
```

`deploy` 完成後會印出網址。沒設定 `ADMIN_KEY` 之前，後台無法登入。

## 活動當天

1. 打開 `/admin` 登入，設定活動名稱、號碼上限和開放時間。
2. 自己先取一個號、叫一次號，確認正常後按「清空號碼」，再重新設定開放時間（清空會關閉取號）。
3. 印出 `/poster` 貼在門口，或把網址提早公布。
4. 按「下 10 位」或「下 20 位」叫號，再按「複製公告」貼到 LINE 社群。

## 限制

- 客人的手機不會跳通知，要自己打開頁面看，所以建議搭配 LINE 社群公告。
- 一個瀏覽器一個號碼，換瀏覽器或用無痕模式可以再取一個。
- Cloudflare 免費方案每天 10 萬次請求。客人頁面開著時約每 15–20 秒更新一次，手機鎖定或切走就停止。

## 本機測試

```sh
npx wrangler dev --var ADMIN_KEY:test-key
npm test   # 另一個終端機；會清空本機號碼
```

## 字型

`src/lato.bin` 是 Lato Regular 的英數字子集（woff2），Copyright (c) 2010-2014 by tyPoland Lukasz Dziedzic，SIL Open Font License 1.1（<http://scripts.sil.org/OFL>）。
