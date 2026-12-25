# 🤖 AI Tech News Aggregator & Discord Bot

這是一個全自動化的科技新聞彙整機器人。它能夠自動讀取 Gmail 中的 TLDR 電子報，利用 Google Gemini AI 進行分析與繁體中文摘要，並將整理好的懶人包自動推播至 Discord 頻道。

## 🏗️ 系統架構 (System Architecture)

```mermaid
graph LR
    A["📧 Gmail <br>(TLDR Emails)"] -->|Trigger & Fetch| B("⚙️ Google Apps Script <br>(Gemini AI Model)")
    B -->|Summarize & Format| C["💬 Discord Webhook <br>(Markdown Notification)"]
    
    style A fill:#ea4335,stroke:#333,stroke-width:2px,color:white
    style B fill:#4285f4,stroke:#333,stroke-width:2px,color:white
    style C fill:#5865F2,stroke:#333,stroke-width:2px,color:white
```

## ✨ 核心功能 (Key Features)

* **自動化監控**：使用 Google Apps Script 定時掃描 Gmail 收件匣。
* **智慧分類**：自動識別信件類別（Web3, AI, DevOps, InfoSec 等 10+ 種分類）。
* **AI 摘要**：串接 **Google Gemini 3.5 Flash-Lite** 模型（可用設定更換），將英文長文轉化為結構化的繁體中文摘要。
* **Rate Limit 保護**：每次最多發送 3 封並有冷卻時間，防止 API 配額超限。
* **不漏信**：確定 Discord 收到後才把該封信標為已讀；摘要或發送失敗的信會保留未讀，下次執行再試。
* **Discord 整合**：使用 Webhook 發送包含日期、顏色標籤的 Markdown 卡片。

## 🛠️ 技術堆疊 (Tech Stack)

* **Runtime**: Google Apps Script (Serverless JavaScript)
* **AI Model**: Google Gemini API (預設 gemini-3.5-flash-lite)
* **Integration**: Gmail API, Discord Webhooks
* **Format**: Markdown, JSON

## 🚀 如何使用 (Setup)

程式在你自己的 Google Apps Script 專案裡執行。更新這個 GitHub repo **不會**自動部署，每次改版都要手動貼上新程式。

### 首次安裝

1.  **取得金鑰**：
    * 至 [Google AI Studio](https://aistudio.google.com/) 申請 Gemini API Key。
    * 在 Discord 頻道設定中建立 Webhook，複製網址。
2.  **貼上程式**：
    * 到 [Google Apps Script](https://script.google.com/) 建立新專案。
    * 將 `Code.gs` 的內容全部貼上並儲存。金鑰不要寫在程式碼裡。
3.  **設定指令碼屬性 (Script Properties)**：
    * 點左側齒輪「專案設定」，在「指令碼屬性」新增下列屬性後儲存。

    | 屬性 | 必填 | 說明 |
    | --- | --- | --- |
    | `GEMINI_API_KEY` | 是 | Gemini API Key |
    | `DISCORD_WEBHOOK_URL` | 是 | Discord Webhook 網址 |
    | `GEMINI_MODEL` | 否 | 模型名稱，不設定時使用 `gemini-3.5-flash-lite` |

4.  **手動執行一次**：
    * 回到編輯器，選擇函式 `processAllTLDREmails` 並按「執行」，依畫面完成授權。
    * 這會真的處理信箱裡未讀的 TLDR 信件並發到 Discord。請看執行紀錄、Discord 訊息，以及信件是否變成已讀。
5.  **設定觸發器**：
    * 點左側時鐘「觸發條件」，新增觸發條件：函式選 `processAllTLDREmails`，活動來源選「時間驅動」，建議每小時執行一次。

### 從舊版升級

舊版把金鑰寫在 `Code.gs` 最上面，**貼上新程式會蓋掉它們**，所以請依序操作：

1.  先把舊程式裡 `GEMINI_API_KEY` 和 `DISCORD_WEBHOOK_URL` 的值，存到上面第 3 步的指令碼屬性。
2.  用新的 `Code.gs` 取代全部舊程式碼並儲存。
3.  手動執行一次 `processAllTLDREmails`，確認結果。
4.  到「觸發條件」確認原本的觸發器還在，且函式是 `processAllTLDREmails`。函式名稱沒有改，不需要重建，也不要重複新增。

### 運作細節

* 每次執行最多發送 3 封、嘗試 6 封，其餘留到下次。
* 摘要太長時會拆成同一則訊息裡的多個區塊；超過 Discord 單則訊息上限的部分會截斷並註明。
* 如果 Discord 已收到訊息、但回應途中斷線，下次執行可能會重複發送同一期。

## 🧪 本機測試 (Tests)

需要 Node.js 20 以上。測試使用 mock，不會連到真實的 Gmail、Gemini 或 Discord；`test` 資料夾不需要貼到 Apps Script。

```bash
node --test
```

## 📝 學習心得 (Learning Outcomes)

* 實作了 **Prompt Engineering** 來優化 AI 的輸出格式與編碼問題。
* 解決了 Google Apps Script 在處理 UTF-8 編碼時的亂碼挑戰。
* 設計了 API 呼叫的速率限制 (Rate Limiting) 機制以符合 Free Tier 配額。

---
*Developed by JHIH-KAI CHEN*
