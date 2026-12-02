// 每日抓取官方防詐快訊，輸出 news.js
// 由 GitHub Actions 執行，不需要任何人的電腦開著。
//
// 資料來源
//   繁體：台灣 165 全民防騙網公開 API https://165.npa.gov.tw/api/article/list/{1,9}
//   簡體：三個官方站點輪替
//         1. 公安部刑偵局反詐專欄（海外 IP 多數會被擋，會自動改用閱讀服務 r.jina.ai）
//         2. 12321 網絡不良與垃圾信息舉報受理中心「防騙預警」（工信部體系，直連可通）
//         3. 中國長安網（中央政法委）案例欄目，只收標題命中反詐關鍵詞的
//
// 原則：只抓官方公開資料，標題改寫成一句白話；抓不到就保留上一次的資料，
//       不編造案例、不為湊數改日期。

import fs from "node:fs/promises";

const OUT_FILE = new URL("../news.js", import.meta.url);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DAY = 86400000;
const MAX_PER_REGION = 8;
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
      // o = 官方原標題，大視窗在沒有摘要時可以顯示「官方公告標題」給長輩對照
      found.push({ t: text, s: "165 全民防騙網", d: date, url, o: title });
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

/* ---- 來源一：公安部刑偵局反詐專欄 ---- */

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

/* ---- 來源三：棗莊公安「反電信網絡詐騙」專欄（山東省公安廳體系，直連可通） ---- */

const ZZ_LIST = "http://gaj.zaozhuang.gov.cn/ztzl/fdxwlzp/";

// 列表項是「&middot; 標題」+ 相對連結，日期藏在 t20261124_xxx.html 這種檔名裡
function parseZaozhuang(html) {
  const items = [];
  const re = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]{6,120}?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const title = m[2]
      .replace(/<[^>]*>/g, "")
      .replace(/&middot;/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
    if (!title || title.length < 6) continue;
    if (/^(首页|反电信网络诈骗|--|鲁公网|鲁ICP)/.test(title)) continue;
    const dm = m[1].match(/t(20\d{2})(\d{2})(\d{2})_/) || m[1].match(/\/(20\d{2})(\d{2})(\d{2})\//);
    if (!dm) continue; // 微信連結沒有日期，先跳過（無法確認新舊）
    items.push({ href: m[1], title, date: `${dm[1]}-${dm[2]}-${dm[3]}` });
  }
  return items;
}

/* ---- 來源二：12321 防騙預警（工信部體系） ---- */

const P12321_LIST = "https://www.12321.cn/warn";

// 版面是「一個日期標題 + 該日期的幾則連結」：
//   <div class="thTitle">2026-11-09</div> … <a href="/arc?aid=12158.html" title="…">
function parse12321(html) {
  const items = [];
  const re = /<div class="thTitle">\s*(\d{4}-\d{2}-\d{2})\s*<\/div>|href="(\/arc\?aid=\d+\.html)"\s+title="([^"]+)"/g;
  let m;
  let date = "";
  while ((m = re.exec(html))) {
    if (m[1]) { date = m[1]; continue; }
    const title = m[3].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (!title || !date) continue;
    items.push({ href: m[2], title, date });
  }
  return items;
}

// 文章頁是純靜態 HTML，正文就在頁面裡；抓第一段有內容的段落當摘要，
// 讓大視窗有東西可以看，抓不到就只顯示標題。
async function fetchDigest(url, timeout = 20000) {
  let html;
  try {
    html = await get(url, {}, timeout);
  } catch {
    try {
      html = await get(READER + url, { "x-respond-with": "html" }, 40000);
    } catch {
      return "";
    }
  }
  const pageTitle = (html.match(/<title>([\s\S]*?)<\/title>/i) || [, ""])[1].replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h\d|td)>/gi, "\n")
    .replace(/<[^>]+>/g, "\n");

  const lines = body
    .split("\n")
    .map((s) =>
      s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
       .replace(/&gt;/g, " ").replace(/&lt;/g, " ").replace(/&#?\w+;/g, " ")
       .replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 30 && /[\u4e00-\u9fa5]/.test(s))
    // 頁面標題、麵包屑、作者時間、版權這類都不是正文
    .filter((s) => !pageTitle || !pageTitle.startsWith(s.slice(0, 12)) || s.length > pageTitle.length + 20)
    .filter((s) => !/^(首页|首頁|关于|關於|友情链接|友情鏈接|机构介绍|客服|©|12321网络不良|扫一扫|返回顶部|地址：|邮编|电话|作者|来源|来自|时间|更新|分享)/.test(s))
    .filter((s) => !/(文章来源|更新时间|分享到|责任编辑|作者：|来源：)/.test(s))
    // 正文一定有標點
    .filter((s) => /[。，、；：！？]/.test(s));

  /* 有些站把一段用 <br> 硬切成好幾行。若某行結尾沒有句號，就往下找一行
   * 「看起來是句子開頭」的把它接起來，避免拿到「万元。王女士一听…」這種殘句。 */
  const STARTERS = /^(近日|近期|近來|近年来|目前|当前|随着|隨着|不少|很多|一些|有人|有些|据|據|为|為|在|经|經|根据|根據|[一二三四五六七八九十]、|第.步)/;
  const merged = [];
  for (let i = 0; i < lines.length; i++) {
    let cur = lines[i];
    let j = i;
    while (!/[。！？…」』"]$/.test(cur) && cur.length < 160 && j + 1 < lines.length) {
      const nxt = lines[j + 1];
      if (STARTERS.test(nxt)) break; // 下一行是新的句子開頭，就不要硬接
      cur += nxt;
      j++;
    }
    merged.push(cur);
    i = j;
  }

  const text = merged.filter((s) => !/^[万亿千百十元块份个条名位人年月日号度%]/.test(s));
  const pick = (text.find((s) => /骗|詐|诈|警惕|提醒|转账|汇款|账户|钱|老人|老年/.test(s)) || text[0] || "")
    .replace(/。{2,}/g, "。")
    .replace(/[。，、；：]{2,}/g, (m) => m[0])
    .replace(/([\u4e00-\u9fa5])([。，、；])/g, "$1$2");
  if (pick.length <= 22) return "";
  if (pick.length <= 230) return pick;
  /* 太長就在最近的句號處收尾，不要切在半句話中間 */
  const cut = pick.slice(0, 230);
  const stop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
  return (stop > 120 ? cut.slice(0, stop + 1) : cut + "…");
}

/* ---- 來源三：中國長安網（中央政法委） ---- */

const CHANGAN_PAGES = [
  { url: "https://www.chinapeace.gov.cn/chinapeace/c100022/list_tw2020.shtml", source: "中国长安网 · 以案释法" },
  { url: "https://www.chinapeace.gov.cn/chinapeace/c100016/list2020.shtml", source: "中国长安网 · 案例指导" },
  { url: "https://www.chinapeace.gov.cn/chinapeace/c100017/list2020.shtml", source: "中国长安网 · 智能政法" },
];

// 長安網列表頁的日期只出現在網址裡（/chinapeace/c100022/2026-09/08/content_xxx.shtml）
function parseChangan(html) {
  const items = [];
  const re = /<a[^>]+href="([^"]*\/20\d{2}-\d{2}\/\d{2}\/content_\d+\.s?html)"[^>]*>([\s\S]{4,120}?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const title = m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (!title || /详细|詳情|^\[/.test(title)) continue;
    const dm = m[1].match(/\/(20\d{2})-(\d{2})\/(\d{2})\//);
    if (!dm) continue;
    items.push({ href: m[1], title, date: `${dm[1]}-${dm[2]}-${dm[3]}` });
  }
  return items;
}

// 三個來源各自「先直連、被擋就用閱讀服務」，任何一個掛掉都不影響其他兩個。
async function fetchList(url, parser, want, label) {
  const attempts = [
    () => get(url),
    () => get(READER + url, { "x-respond-with": "html" }, 40000),
  ];
  for (let i = 0; i < attempts.length; i++) {
    try {
      const html = await attempts[i]();
      const items = parser(html);
      if (items.length) {
        console.error(`[hans] ${label} 第 ${i + 1} 個管道取得 ${items.length} 則標題`);
        return items.slice(0, want);
      }
      console.error(`[hans] ${label} 第 ${i + 1} 個管道沒有解析到列表`);
    } catch (e) {
      console.error(`[hans] ${label} 第 ${i + 1} 個管道失敗：${e.message}`);
    }
  }
  return [];
}

async function collectHans() {
  const found = [];
  const seenUrl = new Set();
  const seenText = new Set();

  function push(item, base, source, days) {
    if (!recent(item.date, days)) return false;
    const text = plainHans(item.title);
    if (!text || seenText.has(text)) return false;
    let url;
    try {
      url = new URL(item.href, base).toString().replace(/^http:/, "https:");
    } catch {
      return false;
    }
    if (seenUrl.has(url)) return false;
    seenUrl.add(url);
    seenText.add(text);
    found.push({ t: text, s: source, d: item.date, url, o: item.title.trim() });
    return true;
  }

  // 1) 公安部刑偵局（最貼近官方口徑；海外 IP 常被擋，擋了就靠下面兩個來源補）
  const mps = await fetchList(MPS_LIST, parseMps, 8, "公安部");
  for (const it of mps) if (found.length < 2) push(it, MPS_LIST, "公安部刑侦局 · 反诈专栏", 45);

  // 2) 棗莊公安反詐專欄：內容最貼近長輩日常，收 3 則
  const zz = await fetchList(ZZ_LIST, parseZaozhuang, 10, "枣庄反诈");
  let zzTaken = 0;
  for (const it of zz) {
    if (zzTaken >= 3) break;
    if (!recent(it.date, 120)) continue;
    let url;
    try { url = new URL(it.href, "http://gaj.zaozhuang.gov.cn/ztzl/fdxwlzp/").toString(); } catch { continue; }
    if (seenUrl.has(url)) continue;
    const text = plainHans(it.title) || it.title;
    if (!text || seenText.has(text)) continue;
    seenUrl.add(url);
    seenText.add(text);
    found.push({ t: text, s: "枣庄公安 · 反电信网络诈骗", d: it.date, url, o: it.title.trim() });
    zzTaken++;
  }

  // 3) 12321 防騙預警：預警類標題本身就是白話提醒，收 2 則
  const py = await fetchList(P12321_LIST, parse12321, 10, "12321");
  let pyTaken = 0;
  for (const it of py) {
    if (pyTaken >= 2) break;
    const base = "https://www.12321.cn";
    if (!recent(it.date, 90)) continue;
    let url;
    try { url = new URL(it.href, base).toString(); } catch { continue; }
    if (seenUrl.has(url)) continue;
    // 標題自己就看得懂，直接用；看不懂的才丟給規則改寫
    const text = plainHans(it.title) || it.title.replace(/^12321\s*[：:提醒]*\s*/, "").replace(/^【图解】/, "");
    if (!text || seenText.has(text)) continue;
    seenUrl.add(url);
    seenText.add(text);
    found.push({ t: text, s: "12321 举报中心 · 防骗预警", d: it.date, url, o: it.title.trim() });
    pyTaken++;
  }

  // 長安網命中率太低（幾十則才一則反詐），只在前面來源不夠時才去補
  if (found.length < 4) {
    for (const page of CHANGAN_PAGES) {
      if (found.length >= MAX_PER_REGION) break;
      const list = await fetchList(page.url, parseChangan, 6, page.source);
      for (const it of list) {
        if (!/诈骗|骗局|骗术|受骗|反诈|养老钱|非法集资|刷单|返利|公检法|冒充|屏幕共享|保健品|投资理财|追赃/.test(it.title)) continue;
        if (push(it, page.url, page.source, 120)) break;
      }
    }
  }

  // 按發布日期倒序，最新的在最前面
  found.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));

  // 只對前幾則抓摘要（大視窗要顯示完整內容），避免拖慢每日執行
  for (const item of found.slice(0, MAX_PER_REGION)) {
    item.body = await fetchDigest(item.url);
  }

  console.error(`[hans] 本次取得 ${found.length} 则（有摘要 ${found.filter((x) => x.body).length} 则）`);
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
  [/送手机|送礼物|送结缘品|涉诈广告|贴文/, "ad"],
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
  [/钓鱼网站|仿冒|山寨APP/, "phish"],
  [/老年人|养老/, "elder"],
  [/票务|抢票|机票|退改签/, "ticket"],
  [/快递|物流|包裹/, "express"],
  [/红包|优惠|返现|中奖/, "prize"],
  [/征信|洗钱|跑分/, "launder"],
  [/车辆|召回|短信|短信诈骗/, "sms-scam"],
  [/地震|灾害|赈灾|捐款|募捐/, "disaster"],
  [/扣费|会员|自动续费/, "deduct"],
  [/招工|面试|入职|招聘/, "job"],
  [/AI|换脸|声音/, "ai"],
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
    /* 12321 的預警每則是不同主題，但標題都很短、很容易被歸成同一類，
     * 所以這一類只按「同一個連結／同一句話」去重，不套類別去重。 */
    const loose = /12321/.test(String(item.s || ""));
    const kind = loose ? "url:" + url : kindOf(text);
    if (seenText.has(text) || seenKind.has(kind)) continue;
    if (url && seenUrl.has(url)) continue;
    seenText.add(text);
    seenKind.add(kind);
    if (url) seenUrl.add(url);
    // body（完整內容摘要）跟 o（官方原標題）只有簡體那邊才有，有就帶上
    const row = { t: text, s: String(item.s || ""), d: item.d, url };
    if (typeof item.o === "string" && item.o) row.o = item.o;
    if (typeof item.body === "string" && item.body) row.body = item.body;
    out.push(row);
  }
  /* 先按日期排好再取前幾則，否則後面的新資料會被前面的舊資料擠掉 */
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
