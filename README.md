# 長輩防詐演練室：每日快訊（雲端自動更新）

這個資料夾是「讓網頁快訊每天自動更新、不需要任何人的電腦開著」用的。

## 它是怎麼運作的

1. GitHub Actions 每天 **19:40（UTC+8）** 自動執行 `scripts/fetch-news.mjs`
2. 腳本去官方網站抓當天的防詐公告
   - 繁體：台灣 **165 全民防騙網**公開 API（涉詐資訊公告、新聞快訊）
   - 簡體：**公安部刑偵局反詐專欄**（海外 IP 常被擋，會自動改用閱讀服務）
3. 標題改寫成長輩看得懂的一句白話，輸出成 `news.js`
4. 只有內容真的有變化才 commit，避免每天製造無意義的紀錄

抓到多少算多少：只抓得到繁體，就只更新繁體；兩邊都抓不到就保留原檔不動，不會把舊聞標成今天的新聞。

## 網頁怎麼讀到它

`index.html` 依序嘗試三個來源，第一個成功就停：

1. 自己網站的 `news.js`
2. 雲端那份（jsDelivr 上的 `news.js`）
3. 頁面內建的常備提醒（前三者都失敗時才會用到）

## 部署步驟

1. 在 GitHub 建一個 **public** repo（例如 `senior-scam-news`）
2. 把這個資料夾的內容推上去：

   ```bash
   cd cloud-news
   git init
   git add .
   git commit -m "init"
   git branch -M main
   git remote add origin https://github.com/<你的帳號>/senior-scam-news.git
   git push -u origin main
   ```

3. 到 repo 的 **Actions** 分頁，點「更新防詐快訊」→「Run workflow」手動跑一次，確認成功
4. 開 `https://cdn.jsdelivr.net/gh/<你的帳號>/senior-scam-news@main/news.js` 確認看得到內容
5. 把 `index.html` 裡的 `CLOUD_NEWS_URL` 換成上面那個網址，重新發布網頁

jsDelivr 更新會有幾分鐘到幾小時的 CDN 快取，這是正常的。

## 換來源或改寫法

- 想加新的官方來源：改 `scripts/fetch-news.mjs` 的 `collectHant()` / `collectHans()`
- 想改白話寫法：改 `HANT_RULES` / `HANS_RULES`，左邊是比對用的字詞，右邊是寫給長輩看的一句話
- 想改時間：改 `.github/workflows/update-news.yml` 的 cron（UTC 時間，台灣時間減 8 小時）
