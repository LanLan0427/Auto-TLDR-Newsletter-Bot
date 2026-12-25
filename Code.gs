// ================= 設定區 =================
// 金鑰不要寫在程式碼裡。請到 Apps Script「專案設定 > 指令碼屬性」新增：
//   GEMINI_API_KEY       必填，從 Google AI Studio 取得
//   DISCORD_WEBHOOK_URL  必填，Discord 頻道的 Webhook 網址
//   GEMINI_MODEL         選填，不設定就用下面的預設模型
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const MAX_SENT_PER_RUN = 3;      // 一次最多發送幾封，避免超時
const MAX_ATTEMPTS_PER_RUN = 6;  // 一次最多嘗試幾封，避免一直失敗的信擋住其他信
const MAX_THREADS_PER_SEARCH = 20;

// Discord 限制：單一 embed 的 description 4096 字元，整則訊息的 embed 合計 6000 字元
const EMBED_DESCRIPTION_LIMIT = 4096;
const SUMMARY_LIMIT = 5700;      // 留空間給標題與 footer
// =========================================

function getConfig() {
  const props = PropertiesService.getScriptProperties();
  const read = name => (props.getProperty(name) || '').trim();
  const config = {
    geminiApiKey: read('GEMINI_API_KEY'),
    discordWebhookUrl: read('DISCORD_WEBHOOK_URL'),
    geminiModel: read('GEMINI_MODEL') || DEFAULT_GEMINI_MODEL
  };

  const missing = [];
  if (!config.geminiApiKey) missing.push('GEMINI_API_KEY');
  if (!config.discordWebhookUrl) missing.push('DISCORD_WEBHOOK_URL');
  if (missing.length > 0) {
    throw new Error("缺少指令碼屬性：" + missing.join(", "));
  }
  return config;
}

// 同一個 thread 可能有好幾封未讀，逐封找出來，不能只看第一封
function findUnreadTLDRMessages() {
  const messages = [];
  for (const thread of GmailApp.search('from:TLDR is:unread', 0, MAX_THREADS_PER_SEARCH)) {
    for (const message of thread.getMessages()) {
      if (message.isUnread() && message.getFrom().toUpperCase().includes("TLDR")) {
        messages.push(message);
      }
    }
  }
  return messages;
}

function processAllTLDREmails() {
  const config = getConfig();
  const messages = findUnreadTLDRMessages();

  if (messages.length === 0) {
    console.log("目前沒有新的 TLDR 信件");
    return;
  }

  let sentCount = 0;
  for (const message of messages.slice(0, MAX_ATTEMPTS_PER_RUN)) {
    if (sentCount >= MAX_SENT_PER_RUN) break;

    const subject = message.getSubject();
    const body = message.getPlainBody();
    const sender = message.getFrom().toUpperCase(); 

    // 分類邏輯
    let newsletterType = "綜合科技";
    if (sender.includes("TLDR CRYPTO")) newsletterType = "Web3 與區塊鏈";
    else if (sender.includes("TLDR AI")) newsletterType = "人工智慧";
    else if (sender.includes("TLDR DEVOPS")) newsletterType = "DevOps";
    else if (sender.includes("TLDR INFOSEC")) newsletterType = "資安";
    else if (sender.includes("TLDR FINTECH")) newsletterType = "金融科技";
    else if (sender.includes("TLDR FOUNDERS")) newsletterType = "創業";
    else if (sender.includes("TLDR PRODUCT")) newsletterType = "產品";
    else if (sender.includes("TLDR DEV")) newsletterType = "軟體開發";
    else if (sender.includes("TLDR MARKETING")) newsletterType = "行銷";
    else if (sender.includes("TLDR DESIGN")) newsletterType = "設計";
    else if (sender.includes("TLDR DATA")) newsletterType = "資料科學";

    console.log(`處理信件：${subject} (${newsletterType})`);

    // 呼叫 AI 產生 Discord 專用的 Markdown 內容
    const summaryMarkdown = callGeminiAPI(body, newsletterType, config);
    if (!summaryMarkdown) {
      console.error(`摘要失敗，保留未讀，下次再試：${subject}`);
      continue;
    }

    // 確定 Discord 收到才標已讀；失敗就停止這一輪，避免白白消耗 Gemini 配額
    if (!sendToDiscord(newsletterType, summaryMarkdown, config)) {
      console.error(`發送失敗，保留未讀，下次再試：${subject}`);
      break;
    }

    // 只標記這一封，不動同一 thread 的其他信
    message.markRead();
    sentCount++;

    // 冷卻時間
    console.log("休息 5 秒...");
    Utilities.sleep(5000);
  }
}

function callGeminiAPI(emailContent, type, config) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
  
  const promptText = `
    你是一個 ${type} 領域的快訊機器人。請閱讀以下 TLDR 電子報，並用「繁體中文」寫一份適合發在 Discord 的 Markdown 懶人包。

    【排版要求】
    1. 使用 Emoji 讓版面生動 (如 🚨, ⚡, 💡)。
    2. 使用 **粗體** 標示重點。
    3. 連結請使用 [連結標題](網址) 的格式。
    4. 字數控制在 1000 字以內。
    5. 不要使用 HTML 標籤。
    
    【輸出格式範例】
    **🚨 頭條大事**
    * 這裡寫重點... [查看更多](URL)
    
    **💡 關鍵趨勢**
    * 這裡寫趨勢...

    信件內容：
    ${emailContent}
  `;

  const payload = {
    "contents": [{
      "parts": [{ "text": promptText }]
    }]
  };

  const options = {
    "method": "post",
    "contentType": "application/json",
    "payload": JSON.stringify(payload),
    "headers": { "x-goog-api-key": config.geminiApiKey },
    "muteHttpExceptions": true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    const status = response.getResponseCode();
    if (status !== 200) {
      console.error(`Gemini API Error (HTTP ${status}): ${response.getContentText().slice(0, 500)}`);
      return null;
    }
    return extractGeminiText(JSON.parse(response.getContentText()));

  } catch (e) {
    console.error("Gemini API 呼叫失敗: " + e.toString());
    return null;
  }
}

// 取出摘要文字；被安全機制擋下或沒有內容時回傳 null
function extractGeminiText(json) {
  const candidate = json.candidates && json.candidates[0];
  if (!candidate) {
    const reason = (json.promptFeedback && json.promptFeedback.blockReason) || "未提供原因";
    console.error("Gemini 沒有回傳 candidates: " + reason);
    return null;
  }

  const finishReason = candidate.finishReason || "STOP";
  const parts = (candidate.content && candidate.content.parts) || [];
  const text = parts
    .filter(part => part.text && !part.thought)
    .map(part => part.text)
    .join("")
    .trim();

  // MAX_TOKENS 仍有可用的部分內容，其他非正常結束一律視為失敗
  if (!text || (finishReason !== "STOP" && finishReason !== "MAX_TOKENS")) {
    console.error("Gemini 沒有可用的摘要，finishReason: " + finishReason);
    return null;
  }
  if (finishReason === "MAX_TOKENS") console.warn("Gemini 摘要達到輸出上限，內容可能不完整");
  return text;
}

// 找出不超過 limit 的切點，優先切在換行，避免切斷連結或 emoji
function findCutIndex(text, limit) {
  if (text.length <= limit) return text.length;
  const newline = text.lastIndexOf("\n", limit);
  if (newline > limit / 2) return newline;
  const code = text.charCodeAt(limit - 1);
  return code >= 0xD800 && code <= 0xDBFF ? limit - 1 : limit;
}

// 切成符合 Discord 上限的段落。全部放在同一則訊息，才不會只送出一半
function splitForEmbeds(content) {
  let rest = content;
  if (rest.length > SUMMARY_LIMIT) {
    const notice = "\n…（內容過長，已截斷）";
    rest = rest.slice(0, findCutIndex(rest, SUMMARY_LIMIT - notice.length)) + notice;
    console.warn("摘要超過 Discord 上限，已截斷");
  }

  const chunks = [];
  while (rest) {
    const cut = findCutIndex(rest, EMBED_DESCRIPTION_LIMIT);
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  return chunks;
}

// 被限流時該等幾秒。Apps Script 共用 Google 的 IP，有時會被 Cloudflare 擋下，這時回應不是 JSON
function getRetryAfterSeconds(response) {
  try {
    return Number(JSON.parse(response.getContentText()).retry_after) || 1;
  } catch (e) {
    const headers = response.getHeaders();
    return Number(headers["Retry-After"] || headers["retry-after"]) || 10;
  }
}

// 🔥 傳送給 Discord，回傳是否確定發送成功
function sendToDiscord(type, content, config) {
  // 1. 這裡定義 today，確保不會報錯
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy/MM/dd");

  // Discord 的顏色代碼
  let color = 5814783; // 預設藍色
  if (type.includes("Web3")) color = 15105570; // 橘色 (Web3)
  else if (type.includes("人工智慧")) color = 10181046; // 紫色 (AI)
  else if (type.includes("資安")) color = 15158332; // 紅色 (InfoSec)

  const embeds = splitForEmbeds(content).map(description => ({ description, color }));
  // 標題加入日期
  embeds[0].title = `${today} | 📅 最新 ${type} 日報彙整`;
  const lastEmbed = embeds[embeds.length - 1];
  lastEmbed.footer = { "text": "Generated by Gemini AI • TLDR Bot" };
  lastEmbed.timestamp = new Date().toISOString();

  const options = {
    "method": "post",
    "contentType": "application/json",
    "payload": JSON.stringify({ embeds }),
    "muteHttpExceptions": true
  };

  // wait=true：Discord 確定存好訊息才回應，否則沒存成功也不會回報錯誤
  const webhookUrl = config.discordWebhookUrl;
  const url = webhookUrl + (webhookUrl.includes("?") ? "&" : "?") + "wait=true";

  try {
    let response = UrlFetchApp.fetch(url, options);
    // 被限流時最多重試兩次；要等超過 60 秒就留到下次執行
    for (let retry = 0; retry < 2 && response.getResponseCode() === 429; retry++) {
      const retryAfter = getRetryAfterSeconds(response);
      if (retryAfter > 60) break;
      console.warn(`Discord 限流，等待 ${retryAfter} 秒後重試`);
      Utilities.sleep(Math.ceil(retryAfter * 1000));
      response = UrlFetchApp.fetch(url, options);
    }

    const status = response.getResponseCode();
    if (status < 200 || status >= 300) {
      console.error(`Discord 發送失敗 (HTTP ${status}): ${response.getContentText().slice(0, 500)}`);
      return false;
    }
    console.log(`[${today}] 已發送至 Discord`);
    return true;
  } catch (e) {
    // 錯誤訊息可能帶有 Webhook 網址，寫進紀錄前先遮掉
    console.error("Discord 發送失敗: " + e.toString().split(webhookUrl).join("[webhook]"));
    return false;
  }
}
