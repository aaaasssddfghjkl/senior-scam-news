// 每日抓取官方防詐快訊，輸出 news.js
// 由 GitHub Actions 執行，不需要任何人的電腦開著。
//
// 資料來源
//   繁體：台灣 165 全民防騙網公開 API https://165.npa.gov.tw/api/article/list/{1,9}
//   簡體：公安部刑偵局反詐專欄（海外 IP 多數會被擋，會自動改用閱讀服務 r.jina.ai）
//
// 原則：只抓官方公開資料，標題改寫成一句白話；抓不到就保留上一次的資料，
//       不編造案例、不為湊數改日期。

import fs from "node:fs/promises";

const OUT_FILE = new URL("../news.js", import.meta.url);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DAY = 86400000;
const MAX_PER_REGION = 6;
const MAX_AGE_DAYS = 60; // 超過兩個月的舊公告不再進來
const READER = "https://r.jina.ai/";

function recent(dateStr, days = MAX_AGE_DAYS) {
  const t = new Date(dateStr + "T00:00:00+08:00").getTime();
  return Number.isFinite(t) && Date.now() - t < days * DAY;
}

async function get(url, headers = {}, timeout = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { "User-Agent": UA, "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8", ...headers },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 繁體：165 全民防騙網 ---------------- */

// 官網標題多半是公文式寫法（例：115/12/1民眾通報社群平臺涉詐廣告、貼文清單），
// 這裡改寫成長輩一眼看得懂、且忠於原意的白話。
const HANT_RULES = [
  [/社群平臺涉詐廣告|社群平台涉詐廣告|涉詐廣告|貼文清單/,
    "臉書、IG、Threads 上說要送手機、送禮物、送結緣品的貼文，都是騙個資，別留言、別私訊。"],
  [/假投資|博弈|投資網站|網友不會幫你賺錢/,
    "網友說帶你投資、保證賺錢，一定是詐騙。錢匯出去就拿不回來。"],
  [/假檢警|檢警詐騙|核對身分/,
    "電話裡說你涉案、要你核對身分或監管帳戶，就是假檢警。掛掉，打 165。"],
  [/普發|普發現金/,
    "政府發錢不會叫你點連結，也不會叫你先把錢匯出去。看到這種訊息，先打 165 問。"],
  [/一頁式|網購詐騙|超商包裹|包裹詐騙|物流/,
    "只有一頁的購物廣告先別下單。沒訂東西卻收到取貨通知，也別急著付錢。"],
  [/境外帳戶/,
    "165 公布最近被通報的境外帳戶。有人要你把錢匯到境外，先停下來打 165。"],
  [/高風險業者/,
    "接到「網購客服」說訂單設定錯、資料外洩，要你去 ATM 或網銀操作，就是詐騙。先掛掉。"],
  [/帳號被盜|帳號盜用|LINE\s*被盜|再次登入/,
    "LINE 帳號被盜用時別刪 APP，用官方的「再次登入」功能救回來。"],
  [/遊戲點數|點數卡|禮品卡/,
    "有人叫你買遊戲點數或禮品卡，還要把序號念給他，就是詐騙。"],
  [/假冒親友|冒充親友|猜猜我是誰/,
    "自稱親友要借錢，先掛電話，用你原本記得的號碼回撥確認。"],
];

// 沒有對應規則時：標題本身是白話就先放，是公文式寫法就跳過，
// 寧可少一則，也不要塞看不懂的公告名稱給長輩。
function plainHant(title) {
  for (const [re, text] of HANT_RULES) if (re.test(title)) return text;
  return null;
}

async function collectHant() {
  const found = [];
  const seenUrl = new Set();
  const cats = [
    { cat: 9, take: 4 }, // 涉詐資訊公告（每日 17:40 更新）
    { cat: 1, take: 3 }, // 新聞快訊（不定期）
  ];

  for (const { cat, take } of cats) {
    let list;
    try {
      list = JSON.parse(await get(`https://165.npa.gov.tw/api/article/list/${cat}`, { Accept: "application/json" }));
    } catch (e) {
      console.error(`[hant] 165 分類 ${cat} 讀取失敗：${e.message}`);
      continue;
    }
    if (!Array.isArray(list)) continue;

    let taken = 0;
    for (const item of list) {
      if (taken >= take) break;
      const title = String(item.title || "").trim();
      const date = String(item.publishDate || "").slice(0, 10);
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !recent(date)) continue;

      const text = plainHant(title);
      if (!text) continue;
      const url = `https://165.npa.gov.tw/#/article/${cat}/${item.id}`;
      if (seenUrl.has(url) || found.some((x) => x.t === text)) continue;

      seenUrl.add(url);
      found.push({ t: text, s: "165 全民防騙網", d: date, url });
      taken++;
    }
  }

  console.error(`[hant] 本次取得 ${found.length} 則`);
  return found;
}

/* ---------------- 簡體：公安部刑偵局反詐專欄 ---------------- */

const HANS_RULES = [
  [/取现|取款|现金|资金|养老钱/, "要你取大笔现金交给别人，还说别告诉家人——先停下来问银行。"],
  [/屏幕共享|共享屏幕|视频会议/, "有人让你开屏幕共享、说帮你处理，先挂掉，自己打开官方应用查。"],
  [/养老|保健品|迷信|功德|神医/, "直播间说“破财消灾”、卖“神药”的，别转钱。"],
  [/刷单|返利|兼职/, "网上说做任务返利、刷单赚钱的，都是诈骗。"],
  [/公检法|冒充|假冒/, "自称公安、检察院说你涉案的，一律挂掉，打 96110 或 110 核实。"],
  [/投资|理财|荐股/, "网上带你投资、保证赚钱的，都是诈骗。"],
  [/贷款|征信/, "网上说能帮你贷款、修复征信，要先交钱的都是诈骗。"],
];

// 沒有對應規則就跳過，不用泛泛的提醒充數（那樣每天看起來都一樣）。
function plainHans(title) {
  for (const [re, text] of HANS_RULES) if (re.test(title)) return text;
  return null;
}

const MPS_LIST = "https://www.mps.gov.cn/n2255079/n4876594/n5104076/n5104080/index.html";

// 解析列表：<li><a href="…c10684808/content.html" …>标题</a><span>2026-11-28</span></li>
function parseMps(html) {
  const items = [];
  const re = /<a[^>]+href="([^"]*c\d{6,}\/content\.html)"[^>]*>([\s\S]{2,120}?)<\/a>\s*(?:<[^>]+>\s*)*<span>\s*(\d{4}-\d{2}-\d{2})\s*<\/span>/g;
  let m;
  while ((m = re.exec(html))) {
    const title = m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    items.push({ href: m[1], title, date: m[3] });
  }
  return items;
}

async function collectHans() {
  let html = null;
  const attempts = [
    () => get(MPS_LIST),
    () => get(READER + MPS_LIST, { "x-respond-with": "html" }, 40000),
    () => fetch(READER + MPS_LIST, { headers: { "User-Agent": UA } }).then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }),
  ];

  for (let i = 0; i < attempts.length; i++) {
    try {
      html = await attempts[i]();
      if (/content\.html/.test(html)) {
        console.error(`[hans] 第 ${i + 1} 個管道取得成功`);
        break;
      }
      html = null;
      console.error(`[hans] 第 ${i + 1} 個管道回傳的內容不是列表頁`);
    } catch (e) {
      console.error(`[hans] 第 ${i + 1} 個管道失敗：${e.message}`);
    }
  }
  if (!html) return [];

  const found = [];
  for (const item of parseMps(html)) {
    if (!recent(item.date, 45)) continue;
    const text = plainHans(item.title);
    if (!text) continue;
    // 同一件事（例如「破财消灾」）不同天出現，只留最新一次，避免列表重複。
    if (found.some((x) => x.t === text)) continue;

    let url;
    try {
      url = new URL(item.href, MPS_LIST).toString().replace(/^http:/, "https:");
    } catch {
      continue;
    }
    found.push({ t: text, s: "公安部刑侦局 · 反诈专栏", d: item.date, url });
    if (found.length >= MAX_PER_REGION) break;
  }

  // 按發布日期倒序，最新的在最前面
  found.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));

  console.error(`[hans] 本次取得 ${found.length} 则`);
  return found;
}

/* ---------------- 合併與輸出 ---------------- */

function sortDesc(list) {
  return list.slice().sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
}

// 新的排前面，舊的補在後面；同一句提醒、同一個連結，以及同一類手法
// （例如兩則都是「送禮物貼文」）都只留最新的一則，避免跑馬燈重複繞同一句話。
function kindOf(text) {
  for (const [re, canon] of KIND) if (re.test(text)) return canon;
  return text;
}

const KIND = [
  [/送手機|送禮物|送結緣品|涉詐廣告|貼文/, "ad"],
  [/投資|保證賺錢|帶你投資/, "invest"],
  [/涉案|檢警|監管帳戶/, "police"],
  [/普發|發錢/, "cash"],
  [/一頁|包裹|取貨/, "parcel"],
  [/境外帳戶|匯到境外/, "offshore"],
  [/高風險業者/, "risky"],
  [/LINE|帳號被盜/, "line"],
  [/點數|禮品卡/, "card"],
  [/親友|借錢/, "relative"],
  [/现金|取现|取款/, "cash-cn"],
  [/屏幕共享|共享屏幕/, "screen"],
  [/破财消灾|功德|神药/, "blessing"],
  [/刷单|返利/, "brush"],
  [/公检法|公安|检察院/, "police-cn"],
  [/理财|荐股/, "invest-cn"],
  [/贷款|征信/, "loan"],
];

function merge(fresh, previous) {
  const seenText = new Set();
  const seenUrl = new Set();
  const seenKind = new Set();
  const out = [];
  for (const item of [...fresh, ...previous]) {
    if (!item || typeof item.t !== "string" || typeof item.d !== "string") continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.d)) continue;
    const text = item.t.trim();
    const url = String(item.url || "");
    const kind = kindOf(text);
    if (seenText.has(text) || seenKind.has(kind)) continue;
    if (url && seenUrl.has(url)) continue;
    seenText.add(text);
    seenKind.add(kind);
    if (url) seenUrl.add(url);
    out.push({ t: text, s: String(item.s || ""), d: item.d, url });
  }
  return sortDesc(out).slice(0, MAX_PER_REGION);
}

async function readPrevious() {
  try {
    const raw = await fs.readFile(OUT_FILE, "utf8");
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end < start) throw new Error("格式不符");
    const data = JSON.parse(raw.slice(start, end + 1));
    return {
      updated: typeof data.updated === "string" ? data.updated : "",
      hant: Array.isArray(data.hant) ? data.hant : [],
      hans: Array.isArray(data.hans) ? data.hans : [],
    };
  } catch (e) {
    console.error(`[merge] 讀不到舊資料（${e.message}），視為第一次執行`);
    return { updated: "", hant: [], hans: [] };
  }
}

function today() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function main() {
  const prev = await readPrevious();
  const [freshHant, freshHans] = await Promise.all([collectHant(), collectHans()]);

  const hant = merge(freshHant, prev.hant);
  const hans = merge(freshHans, prev.hans);

  if (!hant.length || !hans.length) {
    console.error(`[abort] 資料不全（繁 ${hant.length} / 簡 ${hans.length}），保留原檔不覆寫`);
    process.exit(1);
  }

  const changed =
    JSON.stringify(hant) !== JSON.stringify(prev.hant) ||
    JSON.stringify(hans) !== JSON.stringify(prev.hans);

  const data = {
    updated: changed ? today() : prev.updated || today(),
    hant,
    hans,
  };

  // 單一賦值，寫成易讀的多行格式；只輸出純 JSON，不含任何執行邏輯。
  const body = "window.SCAM_NEWS = " + JSON.stringify(data, null, 2) + ";\n";
  await fs.writeFile(OUT_FILE, body, "utf8");

  console.error(
    changed
      ? `[done] 已更新：繁 ${hant.length} 則、簡 ${hans.length} 則`
      : "[done] 內容沒有變化，維持原檔"
  );
}

main().catch((e) => {
  console.error("[fatal]", e);
  process.exit(1);
});
