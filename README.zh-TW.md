<h1 align="center">career-fetch</h1>

<p align="center">在你的 AI 程式碼 CLI 裡，於本機執行的 AI 求職工具。</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center">
貼上一個職缺。它在你的機器上告訴你這個職缺是否還開著、是否適合你。<br>
它幫你客製化履歷、草擬答案。<strong>按下送出的是你</strong>，除非你指名啟動 <code>auto-apply</code>。
</p>

<p align="center">
  <a href="https://github.com/cyhsu/career-fetch/actions/workflows/test.yml"><img src="https://github.com/cyhsu/career-fetch/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT">
  <img src="https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=node.js&logoColor=white" alt="Node.js 22.13+">
</p>

> career-fetch 從 [career-ops](https://github.com/career-ops-hq/career-ops) v1.41.0（MIT）複製而來，之後在這裡獨立維護。它不與上游同步、不會自己更新，也不傳送任何遙測。致謝與來源見 [NOTICE](NOTICE)。

## 輪到你了

貼上一個你今晚本來要投的職缺。如果結果是<em>不要申請</em>，你就省下了這個晚上。如果結果附上了計畫，你就知道下一步該做什麼。

```bash
git clone https://github.com/cyhsu/career-fetch.git career-fetch
cd career-fetch && npm ci --ignore-scripts
claude   # 或 codex / agy / grok
```

## career-fetch 為你做什麼

貼上一個職缺。它告訴你這個晚上值不值得。

- **還在徵人嗎？** 在你寫下一個字之前，它先確認這則職缺仍然有效。
- **不是你？** 用你真實的履歷給職缺打分，匹配度弱就叫你跳過。你可以不聽。
- **值得投？** 它起草履歷、求職信和申請答案。你來讀。你來送。
- **該找誰聊？** 它找到那個人，起草那則訊息。它從不替你送出。
- **這些東西都去哪了？** 每一份申請都留在你的機器上。沒有任何東西上傳給我們。
- **我該學什麼？** 連續被拒之後，它說出差距在哪。

最初幾次執行會很粗糙。它還不了解你。跟它聊：你的履歷、你想要什麼、你拒絕什麼。把它當成一個招募顧問的第一週。

第一次啟動時，它會在聊天裡把這些都問一遍。沒有任何需要手動設定的東西。

## career-fetch 不做的事

- **送出你沒要求它送出的申請。** 每個 mode 都為每個欄位起草答案，由你審閱並點擊送出。唯一的例外是 [`auto-apply`](modes/auto-apply.md)：你指名啟動、指定職缺後，它只在你設定的分數門檻與每日上限之內送出，送出前後各存一張截圖，遇到 CAPTCHA、登入或你的檔案無法回答的問題就停下。腳本從不發出 POST（`prepare-application.mjs`）。
- **寄送郵件。** 只寫草稿。整個程式碼庫裡沒有任何郵件寄送模組。
- **回傳資料。** 沒有遙測，不檢查更新，沒有我們的後端。你的履歷只從你的機器送往你選擇的 AI 供應商，不去任何別的地方。
- **催你申請低於 4.0/5 的職缺。** 它會告訴你別申請。你可以不聽，它會明說。

它會改寫你的履歷，但絕不能捏造。程式碼裡有一道檢查：PDF 裡的數字或事實如果在你的履歷和 `article-digest.md` 裡都找不到，就會被擋下；但它還無法判斷每一處改寫。每份履歷送出前都請自己讀一遍。詳情見 [FAQ](#常見問題faq)。

## 功能特色

| 功能                     | 說明                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **A-H 評估**             | 職缺摘要、履歷比對（標註每條要求在這個職缺裡有多重要，以及權重來自職缺描述的措辭、結構還是估算，逐條標註；估算永遠不能進入最高一級）、職級策略、薪酬調查、個人化、面試準備（STAR+R），再加上區塊 G 的職缺可信度檢查（是否仍在徵人、是否為重複刊登：只陳述觀察，不下定論），以及一個工作許可訊號（把明確不提供簽證擔保的職缺描述標記為硬性阻礙） |
| **Human-in-the-Loop**    | AI 評估並推薦，你決定並行動。每個 mode 都在送出前停下，最終決定權在你手上；唯一的例外是 `auto-apply`，只有你指名啟動時才會送出 <!-- hitl: absolute guarantee. Keep "every mode stops before Submit" and the single named auto-apply exception; do not add "automatically", "by itself", "without your permission" or any other hedge when translating this row. -->               |
| **ATS PDF 產生**         | ATS 可讀的履歷，根據你自己的經歷、針對每份職缺描述客製，採用 Space Grotesk + DM Sans 設計                                                  |
| **求職信產生器**         | 基於調查的求職信：關鍵字呼應、四個互動式角度提問（為什麼／問題／方法／語氣）、在對話中審核草稿，以及透過與履歷相同的 HTML + Playwright 流程產生 A4 PDF。每次評估自動起草；用 `/career-fetch cover` 依需求完成並產生 |
| **履歷之外**             | 企業調查（[`deep`](modes/deep.md)）揭示 AI 策略、近期動向、工程文化，以及你的履歷應該採取的角度。聯絡人探索（[`contacto`](modes/contacto.md)）找出值得聯絡的招募主管、招募人員或團隊成員，並草擬一則不超過 300 字元、針對聯絡人類型調整過的 LinkedIn 訊息。正式申請郵件草稿（[`email`](modes/email.md)）把已評估的報告或貼上的職缺描述變成主旨、內文和附件清單，不寄送、不送出、不點擊任何內容。申請讓你排進隊伍，調查讓你獲得對話。 |
| **模式分析**             | 拒信模式與各 ATS 管道的推進率（`analyze-patterns.mjs`）、整個求職週期的漏斗統計（`stats.mjs`）、重複刊登偵測，重複刊登可能是幽靈職缺的跡象（`detect-reposts.mjs`） |

<details>
<summary><b>它還能做的所有事</b></summary>

| 功能                     | 說明                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **自動流程**             | 貼上一個 URL，獲得完整評估 + PDF + 追蹤紀錄                                                                                               |
| **面試故事庫**           | 跨評估累積 STAR+反思故事：5 到 10 個主故事，可以針對你遇到的行為面試問題靈活調整                                                                         |
| **談判話術**             | 薪資談判框架、應對地域折價、以競爭 offer 作為籌碼                                                                                         |
| **申請郵件草稿**         | 從報告或貼上的職缺描述產生給招募人員、內推或主動應徵的正式郵件，包含主旨、附件清單、有憑有據的契合點，以及來自你個人資料的聯絡資訊區塊。僅限草稿：career-fetch 從不寄送、送出或點擊任何內容。 |
| **求職平台掃描器**       | 預先設定 100+ 家企業（Anthropic、OpenAI、ElevenLabs、Retool、n8n…）+ 跨 Ashby、Greenhouse、Lever、Wellfound 的自訂網頁搜尋查詢             |
| **已募資企業探索**       | 以審閱為先的 `company:funded` 指令從結構化的公開資料來源列出近期獲得募資的企業與來源診斷，不更動你的資料                                    |
| **批次處理**             | 用無頭 Claude Code worker（`claude -p`）並行評估，每個 worker 只能執行指定的 career-fetch 腳本                                                                                  |
| **Web UI**               | 本機瀏覽器介面（只綁定 127.0.0.1），可瀏覽流程、改狀態、處理 Inbox、產生 PDF                                                               |
| **流程完整性**           | 自動合併、去重、狀態正規化、健康檢查                                                                                                      |
| **面試套件**             | 按時間區塊安排的準備計畫、附回饋的練習、面試後檢討（[`interview/`](modes/interview/README.md)），以及企業警訊偵測器（[`interview-redflag`](modes/interview-redflag.md)） |
| **Offer 階段**           | 合約閱讀助手：逐條款解讀加上給律師的問題清單（[`offer-prep`](modes/offer-prep.md)），以及期望／公告／實際薪資差距分析器（`salary-gap.mjs`）   |
| **跟進與回覆**           | 跟進節奏計算器與預設提醒（`followup-cadence.mjs`、`followup-seed.mjs`）；把雇主回覆歸類為追蹤紀錄更新（[`reply-watch`](modes/reply-watch.md)） |
| **外掛系統**             | 可選整合（Gmail、Notion、Apify + 社群註冊表），預設關閉；見 [docs/PLUGINS.md](docs/PLUGINS.md)                                              |

</details>

## 運作原理

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.svg"><img src="docs/how-it-works-light.svg" alt="How it works: you paste a job URL or description. Archetype Detection classifies it as LLMOps, Agentic, PM, SA, FDE or Transformation. The A-H Evaluation reads resume.md and covers match, gaps, comp research, STAR stories and legitimacy. It produces a report (reports/*.md), the tailored CV in the format set by cv.output_format — a PDF by default — and a tracker entry (data/applications.md)." width="760"></picture></p>

## 快速開始

```bash
git clone https://github.com/cyhsu/career-fetch.git career-fetch
cd career-fetch
npm ci --ignore-scripts                      # 依 package-lock.json 安裝確切版本，不執行安裝腳本
npx --no-install playwright install chromium # 只有產生 PDF 時才需要
claude   # 或 codex / agy / grok，在這個資料夾開啟你的 AI CLI
```

**第一次啟動時，career-fetch 會透過聊天帶你完成設定（你的履歷、個人資料和目標職位）。不需要手動編輯任何檔案。**

接著請你的 CLI 依你調整系統：「把職位原型改成後端工程」、「把這 5 家公司加進 portals.yml」、「用我貼上的這份履歷更新我的個人資料」。貼上職缺網址或職缺內容，就會跑完整流程。在非 Debian/Ubuntu 的 Linux 發行版上，如果產生 PDF 時瀏覽器無法啟動，請用套件管理工具安裝 Chromium 需要的系統函式庫。

LinkedIn 職缺通知：直接貼上郵件內容。不需要 Google 帳號。見 [docs/LINKEDIN_JOBS.md](docs/LINKEDIN_JOBS.md)。

### 以外掛安裝

| CLI | 安裝方式 |
| --- | --- |
| Claude Code | `/plugin marketplace add cyhsu/career-fetch`，再執行 `/plugin install career-fetch@career-fetch`（[docs/CLAUDE_PLUGIN.md](docs/CLAUDE_PLUGIN.md)） |
| Codex | 本儲存庫的 `.codex-plugin/` manifest（[docs/CODEX.md](docs/CODEX.md)） |
| Antigravity | `antigravity-directory/` 套件（[antigravity-directory/README.md](antigravity-directory/README.md)） |
| Grok | 沒有外掛：使用上面的 clone 方式 |

### 更新

career-fetch 從不自己更新。想要新版本時：

```bash
git pull
npm ci --ignore-scripts
```

你的履歷、個人資料、追蹤表和報告都在 gitignore 裡，所以 `git pull` 永遠不會動到它們（[DATA_CONTRACT.md](DATA_CONTRACT.md)）。

> **這套系統設計成由你的 AI 程式碼 CLI 自己來客製化。** 模式、職位原型、評分權重、談判腳本，直接請它改就好。它讀的就是它自己使用的檔案，所以知道該改哪裡。

完整設定指南見 [docs/SETUP.md](docs/SETUP.md)，各 CLI 的執行方式見 [docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md)。

## 使用方式

把職缺連結或職缺描述貼到你的 AI CLI 中。career-fetch 會檢查附有連結的職缺是否仍在徵才（貼上的文字沒有可檢查的連結），對照你的履歷評分，撰寫報告，客製化你的履歷（預設為 PDF），並在你的追蹤表中新增一列。大多數日子這樣就夠了。其餘一切都是依名稱呼叫的模式。如果無法讀取某則職缺，流程會停下並請你貼上文字或分享螢幕截圖。

### 如何呼叫模式

| CLI | 如何呼叫 `scan` |
| --- | --- |
| Claude Code、Antigravity CLI（`agy`）、Grok Build CLI | `/career-fetch scan` |
| Codex | 自然語言：「Run the career-fetch scan mode」 |

單獨輸入 `/career-fetch` 會顯示命令選單（在使用它的 CLI 中）。自然語言在所有受支援的 CLI 中都能用。作為 Claude Code 外掛使用時，指令是 `/career-fetch:career-fetch`。

它們共用同一個路由器 `.agents/skills/career-fetch/SKILL.md` 和同一批 `modes/*.md` 檔案，所以每個 CLI 都以相同方式路由請求（大量使用瀏覽器的模式還需要 Playwright 工具）。Codex 不保證支援斜線命令：請用自然語言提出要求，或用 `codex exec "Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123"` 以無頭方式執行一則提示詞（[docs/CODEX.md](docs/CODEX.md)）。如何在每個受支援的 CLI 中執行、具備無頭命令的 CLI 所對應的命令，以及 各 CLI 的設定說明，都在 [docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md) 中。

### 日常命令

| 命令 | 作用 |
| --- | --- |
| *貼上連結或職缺描述* | 完整流程：職缺是否仍在徵才的檢查（僅限連結）、A-G 評估（高分時另加 H）、報告、客製化履歷（預設 PDF）、追蹤表新增一列 |
| `scan` | 掃描你的求職平台以發現新職缺，並加入收件匣（`data/pipeline.md`） |
| `pipeline` | 處理收件匣中等待的連結（standard 與 premium 層級可能略過明顯不合的） |
| `apply` | 與你一起逐欄填寫申請表。送出前會停下 |
| `auto-apply` | 替你填寫並送出申請（需指名啟動；分數門檻與每日上限設定在 `config/profile.yml`） |
| `tracker` | 每份申請目前的進度 |
| `followup` | 哪些申請該跟進了，並附草稿 |

<details>
<summary><b>所有命令，依求職階段分類</b></summary>

`oferta`、`ofertas` 和 `contacto` 保留原本的西班牙語名稱，意思分別是：offer、多個 offer、聯絡人。

**尋找職缺**

| 命令 | 作用 |
| --- | --- |
| [`scan`](modes/scan.md) | 掃描求職平台並發現新職缺 |
| [`discover`](modes/discover.md) | 把公司名稱清單解析為可掃描的 ATS 招募頁。預設只預覽，僅在加上 `--write` 時才附加到 `portals.yml`（零 token） |
| [`pipeline`](modes/pipeline.md) | 處理收件匣（`data/pipeline.md`）裡待處理的連結 |
| [`triage`](modes/triage.md) | 在完整評估之前，依據 `modes/_brief.md` 快速做一輪是否值得投的初篩（不寫入任何檔案） |
| [`batch`](modes/batch.md) | 用無頭 worker 評估大量職缺（Claude 下並行，其他 CLI 下逐一處理） |
| [`titles`](modes/titles.md) | 根據你的履歷推薦相近的職稱，以擴大搜尋範圍 |

**評估職缺**

| 命令 | 作用 |
| --- | --- |
| *貼上連結或職缺描述* | [Auto-pipeline](modes/auto-pipeline.md)：評估 + 報告 + 客製化履歷（預設 PDF） + 追蹤表項目 |
| [`oferta`](modes/oferta.md) | 僅評估，區塊 A 到 G，高分時另加 H（不產生 PDF） |
| [`ofertas`](modes/ofertas.md) | 比較並排序多個職缺 |
| [`deep`](modes/deep.md) | 針對企業的深度調查提示詞 |
| [`eu-swe`](modes/regional/eu-swe.md) | 在準備履歷、申請或面試之前，校準一份歐洲軟體工程職缺的申請 |

**申請**

| 命令 | 作用 |
| --- | --- |
| [`prepare-resume`](modes/prepare-resume.md) | 為單一職缺產出 ATS 最佳化履歷 PDF（別名：`pdf`） |
| [`prepare-all`](modes/prepare-all.md) | 為單一職缺準備客製化履歷、求職信與草擬答案。不開瀏覽器、不送出 |
| [`ats`](modes/ats.md) | 檢查產生的履歷對 ATS 是否友善：評分及可修正的問題 |
| [`text`](modes/text.md) | 客製化的 markdown 履歷（與 `resume.md` 一致，不產生 PDF） |
| [`latex`](modes/latex.md) | 把履歷匯出為 LaTeX/Overleaf 的 `.tex` |
| [`latex-tex`](modes/latex-tex.md) | 就地客製化你自己的 `resume.tex`（需主動啟用；預設仍是 `resume.md`） |
| [`cover`](modes/cover.md) | 求職信，根據貼上的職缺描述或已評估的報告（`cover {slug}`） |
| [`email`](modes/email.md) | 正式的求職郵件草稿。僅限草稿：絕不寄出、提交或點擊 |
| [`contacto`](modes/contacto.md) | 找到用人主管、招募人員或同業，並草擬一則 LinkedIn 訊息 |
| [`apply`](modes/apply.md) | 即時申請助手（使用此儲存庫中的 Playwright）。不會送出 |
| [`auto-apply`](modes/auto-apply.md) | 不經審閱就填寫並送出申請。只能指名啟動：分數門檻、每日上限、送出前後截圖；遇到 CAPTCHA、登入或無法回答的問題就停下 |

**面試**

| 命令 | 作用 |
| --- | --- |
| [`interview-prep`](modes/interview-prep.md) | 針對特定公司的面試準備文件 |
| [`interview/plan`](modes/interview/plan.md) | 為即將到來的面試擬定依時段劃分的準備計畫 |
| [`interview/practice`](modes/interview/practice.md) | 模擬面試，一次一個問題，並給予回饋 |
| [`interview/debrief`](modes/interview/debrief.md) | 面試後檢討：補足不足之處，預測下一輪 |
| [`interview-redflag`](modes/interview-redflag.md) | 到職前分析雇主的警訊 |

**申請之後**

| 命令 | 作用 |
| --- | --- |
| [`tracker`](modes/tracker.md) | 申請狀態總覽 |
| [`followup`](modes/followup.md) | 跟進節奏：標記逾期的申請，產生草稿 |
| [`reply-watch`](modes/reply-watch.md) | 將雇主的回覆分類，並建議更新追蹤表 |
| [`outcome`](modes/outcome.md) | 記錄申請結果並封存相關產出 |
| [`offer-prep`](modes/offer-prep.md) | 與你一起閱讀收到的 offer 或合約：逐條梳理條款，並列出要問律師的問題（不構成法律建議） |

**你的個人資料與履歷**

| 命令 | 作用 |
| --- | --- |
| [`interview`](modes/interview.md) | 資料設定：圍繞你的經歷進行互動式訪談，據此建立履歷與個人資料（不是面試練習） |
| [`intake`](modes/intake.md) | 根據 `documents/` 中的檔案（主履歷、LinkedIn 匯出）建立或充實你的個人資料。未經你確認不會寫入任何內容 |
| [`master-profile`](modes/master-profile.md) | 匯入、審閱並驗證你的 Master Career Profile，並把選定的事實準備成履歷重點 |
| [`add`](modes/add.md) | 向履歷新增專案、論文或職位（擷取、預覽、確認） |
| [`expand`](modes/expand.md) | 根據你的個人資料連結，發現履歷中缺少的能力 |
| [`retro`](modes/retro.md) | 回顧本次工作階段，把你教給它的內容保存為規則（只寫入你接受的） |

**優化你的投遞方向**

| 命令 | 作用 |
| --- | --- |
| [`patterns`](modes/patterns.md) | 分析被拒模式並優化投遞方向 |
| [`calibrate`](modes/calibrate.md) | 檢查你的評估分數能否預測真實結果。僅供參考：絕不更動評分 |
| [`upskill`](modes/upskill.md) | 根據你已評估的所有報告做技能落差分析 |
| [`training`](modes/training.md) | 對照你的 North Star 評估課程或證照 |
| [`project`](modes/project.md) | 評估作品集專案的想法 |

**系統**

| 命令 | 作用 |
| --- | --- |
| [`agent-inbox`](modes/agent-inbox.md) | 把請求排入下一次工作階段的佇列，並在那時處理（`data/agent-inbox.md`）。`inbox` 同樣可用 |

</details>

## 預設掃描平台

掃描器內建 **100+ 家企業**可直接掃描，以及涵蓋主流求職網站的 **35+ 條搜尋查詢**。把 `templates/portals.example.yml` 複製為 `portals.yml`，再加入你自己的：

**AI 實驗室：** Anthropic、OpenAI、Mistral、Cohere、LangChain、Pinecone
**語音 AI：** ElevenLabs、PolyAI、Parloa、Hume AI、Deepgram、Vapi、Bland AI
**AI 平台：** Retool、Airtable、Vercel、Temporal、Glean、Arize AI
**客服中心：** Ada、LivePerson、Sierra、Decagon、Talkdesk、Genesys
**企業級：** Salesforce、Twilio、Gong、Dialpad
**LLMOps：** Langfuse、Weights & Biases、Lindy、Cognigy、Speechmatics
**自動化：** n8n、Zapier、Make.com
**歐洲：** Factorial、Attio、Tinybird、Clarity AI、Travelperk

**搜尋的求職網站：** 55+ 個供應商模組涵蓋 ATS API、整站資料來源、XML/RSS 來源、markdown 來源和本機解析器。完整表格見[支援的求職網站](docs/SUPPORTED_JOB_BOARDS.md)。

預設情況下 `node scan.mjs`（即 `npm run scan`）信任每個 ATS 資料來源回傳的內容。有些企業在職缺關閉後仍會把過期職缺留在公開 API 裡，這些過期項目可能會混進 `pipeline.md`。加上 `--verify` 可以在 API 階段之後啟動 Playwright，在過期職缺進入流程之前把它們剔除：

```bash
node scan.mjs --verify          # zero-token discovery + Playwright liveness check
```

驗證是循序執行的，而且只針對新職缺（去重之後），所以成本是有上限的。

## Web UI

本機網頁介面，可以瀏覽流程、修改應徵狀態、處理 Inbox、產生 CV。它讀寫的檔案跟 CLI 相同，只綁定 127.0.0.1，不會把資料送到任何地方。

```bash
npm --prefix web ci --ignore-scripts   # 只需一次
npm run ui                             # 啟動並打開瀏覽器
```

`npm run ui` 跑的是開發伺服器，每頁第一次打開時才編譯；日常使用建議裝成開機服務（`node web/scripts/web-service.mjs install`），它跑的是正式建置版。目前是 alpha 版，選用：除非你主動啟動，否則不會執行任何東西。參數和開機自動啟動的設定見 [`web/README.md`](web/README.md) 與 [`docs/WEB_UI.md`](docs/WEB_UI.md)。

## 專案結構

```
career-fetch/
├── AGENTS.md                    # Canonical agent instructions (all CLIs)
├── CLAUDE.md                    # Claude Code wrapper (imports AGENTS.md)
├── CODEX.md                     # Codex wrapper (imports AGENTS.md)
├── GEMINI.md                    # Legacy no-op guard to avoid Antigravity duplicate context
├── resume.md                        # Your CV (create this)
├── article-digest.md            # Your proof points (optional)
├── config/
│   └── profile.example.yml      # Template for your profile
├── modes/                       # Skill modes
│   ├── _shared.md               # 共用評分規則（系統檔案）
│   ├── oferta.md                # Single evaluation
│   ├── pdf.md                   # PDF generation
│   ├── cover.md                 # Cover letter generation
│   ├── email.md                 # Formal application email drafts
│   ├── scan.md                  # Portal scanner
│   ├── batch.md                 # Batch processing
│   └── ...
├── templates/
│   ├── cv-template.html         # ATS-optimized CV template
│   ├── portals.example.yml      # Scanner config template
│   └── states.yml               # Canonical statuses
├── batch/
│   ├── batch-prompt.md          # Self-contained worker prompt
│   └── batch-runner.sh          # Orchestrator script
├── data/                        # Your tracking data (gitignored)
├── reports/                     # Evaluation reports (gitignored)
├── output/                      # Generated PDFs (gitignored)
├── fonts/                       # Space Grotesk + DM Sans
├── docs/                        # Setup, customization, budget guide, architecture
└── examples/                    # Sample CV, report, proof points
```

## 外部資料目錄（選用）

預設情況下，使用者層資料（如 `resume.md`、`portals.yml`，以及 `data/`、`reports/`、`output/` 資料夾）位於專案根目錄內。

為了把個人資料和程式碼分開（更方便切換分支、拉取更新或測試多個個人資料），你可以按以下優先順序設定一個外部資料目錄：

1. **環境變數：** 設定 `CAREER_OPS_ROOT` 或 `CAREER_OPS_DATA_DIR` 環境變數：
   ```bash
   export CAREER_OPS_ROOT=~/my-career-data
   ```
2. **標記檔案：** 在儲存庫根目錄建立一個 `.career-ops-data` 檔案，內容是你的資料目錄路徑。
3. **預設：** 使用儲存庫根目錄。

解析完成後，所有使用者檔案都相對於該資料夾解析和寫入，而提示詞檔案和腳本仍然相對於儲存庫解析。

- **覆寫追蹤檔：** 你也可以設定 `CAREER_OPS_TRACKER` 直接覆寫申請追蹤檔的路徑。
- **寫入：** 所有寫入操作（如合併）都以 `{DATA_ROOT}/data/applications.md` 為標準目標。
- **掃描器設定：** `portals.yml` 在 `{DATA_ROOT}/portals.yml` 讀取和驗證，所以 `node validate-portals.mjs` 檢查的正是 `scan.mjs` 讀取的那個檔案。
- **產生的文件：** 客製履歷和求職信寫入 `{DATA_ROOT}/output/`，把它們連結到報告的 PDF 清單位於 `{DATA_ROOT}/data/pdf-index.tsv`。在未設定 `CAREER_OPS_TRACKER` 時，限定這些寫入範圍的追蹤工作區是資料根目錄，而不是程式碼的 checkout。
- **追蹤檔覆寫下的 PDF：** `generate-pdf.mjs` 會先解析 `CAREER_OPS_TRACKER`，再推導工作區，所以設定了覆寫時，工作區就是存放該追蹤檔的資料夾（如果追蹤檔位於 `data/` 資料夾中，則是它的上一層資料夾）。這時履歷的 HTML 和每個 PDF 都必須位於該工作區內，清單也會移到它的 `data/pdf-index.tsv`。求職信仍以 `{DATA_ROOT}/output/` 為目標，所以當該資料夾不在追蹤檔的工作區內時，求職信會被拒絕寫入。
- **程式碼層維持不動：** `node_modules/`、`providers/`、`modes/` 以及腳本本身一律相對於儲存庫解析，從不相對於資料根目錄。

Web UI、Node.js 腳本和 AI 代理模式都會自動遵循這個解析層級。

## 技術堆疊

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat&logo=node.js&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-2EAD33?style=flat&logo=playwright&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-000000?style=flat&logo=next.js&logoColor=white)

支援的 CLI：Claude Code、Codex、Antigravity CLI、Grok Build CLI。

## 常見問題（FAQ）

**career-fetch 是什麼？**
career-fetch 是一個開源的 AI 求職工具，在你的 AI 程式碼 CLI（Claude Code、Codex、Antigravity 或 Grok）裡於本機執行，把每一個決定都留給你。它依你的履歷評估職缺、產生適配 ATS 的 PDF、找出該聯絡的對象，並在一個地方追蹤所有進度。它從 [career-ops](https://github.com/career-ops-hq/career-ops) 複製而來，之後獨立維護（見 [NOTICE](NOTICE)）。

**客製化履歷會捏造內容嗎？**
不應該，提示詞裡也這麼寫：只改寫，絕不捏造。`generate-pdf` 會擋下數字或事實在你的資料來源中找不到的履歷，除非你傳入 `--skip-fact-check`。`prepare-resume` 模式還會執行 `cv-title-check.mjs`：它依公司和日期，把客製化履歷中的每個職稱與 resume.md 中同一份工作的職稱比對，有不同就請你決定保留還是改回。它只提醒、不阻擋，因為調整職稱的寫法有時是你自己的選擇。目前還沒有任何檢查評判改寫：[#1411](https://github.com/career-ops-hq/career-ops/issues/1411)（不通過即阻止的真實性檢查）在追蹤這一點。在此之前，每份履歷送出前都請自己讀一遍。[法律聲明](LEGAL_DISCLAIMER.md) 用更長的篇幅說了同樣的話。

**我可以免費執行 career-fetch，或改用較便宜／本機的模型嗎？**
可以。Antigravity CLI 有免費額度（[docs/FREE_TIER.md](docs/FREE_TIER.md)），預算指南也說明了較便宜的模型和本機端點。完整設定見 [docs/RUNNING_ON_A_BUDGET.md](docs/RUNNING_ON_A_BUDGET.md)。

**我已經付費訂閱 Claude Pro/Max，為什麼 career-fetch 還在燒 API 額度？**
因為環境變數中的 `ANTHROPIC_API_KEY` 優先於你已登入的訂閱：CLI 會改用這把金鑰，並按 token 計費。執行 `echo $ANTHROPIC_API_KEY`，若有印出任何內容，就把它從 shell 設定檔移除、重開終端機並執行 `/login`。批次模式是例外，因為 `claude -p` 的 worker 不會使用互動式登入：執行一次 `claude setup-token`，把結果匯出為 `CLAUDE_CODE_OAUTH_TOKEN`。完整步驟見 [docs/RUNNING_ON_A_BUDGET.md](docs/RUNNING_ON_A_BUDGET.md#2b-already-paying-for-a-subscription-make-sure-you-are-using-it)。

**career-fetch 支援哪些 AI CLI？**
Claude Code、Codex、Antigravity CLI 和 Grok Build CLI。四個都能互動式執行所有模式；批次只支援 Claude Code，因為只有它能把無頭 worker 限制在指定的腳本（[docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md)）。

**career-fetch 會自己更新嗎？**
不會。它從不檢查或下載新版本。要更新時，先看過變更內容，再執行 `git pull` 和 `npm ci --ignore-scripts`。

**要怎麼在 Windows 上安裝 career-fetch？**
career-fetch 可以在 Windows 上執行。平台相關的設定和已知的坑（Git Bash 偵測、行尾符號、工作排程器）在 [docs/WINDOWS.md](docs/WINDOWS.md)。如果安裝過程中技能因 symlink 錯誤而載入失敗，解法在 [docs/FAQ.md](docs/FAQ.md)。完整步驟見 [docs/SETUP.md](docs/SETUP.md)。

**career-fetch 會自動幫我投遞職缺嗎？**
只有在你指名要求時才會。career-fetch 是篩選器，不是亂槍打鳥的自動投遞工具。AI 負責評估、排序與草擬；審閱與決定由你來做，由你按下送出。唯一的例外是 `auto-apply`：你為指定的職缺啟動它，它只送出分數達到門檻（預設 4.0）的職缺，每天最多送到你設的上限（預設 30），每次送出前後各存一張截圖。

**career-fetch 是免費且開源的嗎？**
是。程式碼採 MIT 授權，[`employers/`](employers/) 裡的雇主資料採 CC BY 4.0，沒有付費方案。

## 免責聲明

**career-fetch 是一個在本機執行的開源工具，不是託管服務。** 使用本軟體即表示你確認：

1. **你掌控自己的資料。** 你的履歷、聯絡方式和個人資料留在你的機器上，直接傳送給你選擇的 AI 供應商（Anthropic、OpenAI 等）。我們不收集、不儲存、也無法存取你的任何資料。
2. **你掌控 AI。** 預設提示詞指示 AI 不要自動送出申請，但 AI 模型可能出現無法預測的行為。如果你修改了提示詞或使用其他模型，風險自負。**送出前務必檢查 AI 產生內容的正確性。**
3. **你遵守第三方條款。** 你必須按照所互動求職平台（Greenhouse、Lever、Workday、LinkedIn 等）的服務條款使用本工具。不要用本工具向雇主發送垃圾訊息或衝擊 ATS 系統。
4. **不作任何保證。** 評估是建議，不是事實。AI 模型可能虛構技能或經歷。作者不對就業結果、被拒的申請、帳號限制或任何其他後果負責。

完整內容見 [LEGAL_DISCLAIMER.md](LEGAL_DISCLAIMER.md)。本軟體依據 [MIT 授權](LICENSE)「按原樣」提供，不附帶任何形式的保證。

## 參與貢獻與社群

- **問題與想法：** [GitHub Discussions](https://github.com/cyhsu/career-fetch/discussions)
- **錯誤回報與功能需求：** [Issues](https://github.com/cyhsu/career-fetch/issues)
- **參與貢獻：** [CONTRIBUTING.md](CONTRIBUTING.md) · [行為準則](CODE_OF_CONDUCT.md) · [治理方式](GOVERNANCE.md)
- **資安問題：** 請私下回報，見 [SECURITY.md](SECURITY.md)

## 授權條款

程式碼採 [MIT](LICENSE)；[`employers/`](employers/) 的資料採 [CC BY 4.0](employers/LICENSE)；字型採 SIL Open Font License。依 MIT 授權要求，career-fetch 保留 career-ops 的著作權聲明；[NOTICE](NOTICE) 列出各部分的來源。
