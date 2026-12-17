// Traditional Chinese (Taiwan) translations of the web UI.
//
// Keys are the English source strings passed to t(); a string missing here
// shows in English (core.mjs falls back to the key). Placeholders such as {n}
// and tags such as <b>…</b> must survive translation unchanged:
// tests/lib/i18n-zh-tw.test.mjs checks that every translation keeps the same
// placeholders and tags as its key.
//
// "Resume" is translated 履歷; "resume.md" stays as the file name.

/** @type {Record<string, string>} */
export const ZH_TW = {
  // ── Navigation and shell ──────────────────────────────────────────────
  "Today": "今日",
  "Explore": "探索",
  "Scheduled scans": "排程掃描",
  "Pipeline": "求職流程",
  "Follow-ups": "追蹤提醒",
  "Portals": "職缺來源",
  "Analytics": "統計分析",
  "Resume": "履歷",
  "New application": "新增應徵",
  "Documents": "文件",
  "Preparation": "準備資料",
  "Config": "設定",
  "New": "新",
  "Easy": "簡單",
  "Menu": "選單",
  "Open menu": "打開選單",
  "Close menu": "關閉選單",
  "Navigation menu": "導覽選單",
  "career-fetch home": "career-fetch 首頁",
  "Skip to content": "跳到主要內容",
  "Hide sidebar": "隱藏側邊欄",
  "Show sidebar": "顯示側邊欄",
  "Change page width": "調整頁面寬度",
  "Page width: small / medium / full": "頁面寬度：窄 / 中 / 全寬",
  "Dark mode": "深色模式",
  "Switch to light mode": "切換為淺色模式",
  "Switch to dark mode": "切換為深色模式",
  "Language": "語言",
  "Ask<b> the assistant</b>": "詢問<b>助理</b>",
  "Dismiss": "關閉",

  // ── Product tour ──────────────────────────────────────────────────────
  "Product tour": "操作導覽",
  "Welcome to career-fetch": "歡迎使用 career-fetch",
  "Want a quick tour? It shows, in order, where to add your resume, how to score a job, and where to track what you applied to. About a minute.":
    "要看一下操作導覽嗎？它會依序帶你看：在哪裡放履歷、怎麼評估一個職缺、在哪裡追蹤已投遞的應徵。大約一分鐘。",
  "Not now": "之後再說",
  "Start the tour": "開始導覽",
  "You can replay it any time from the compass icon at the bottom of the sidebar.": "之後隨時可以點側邊欄底部的指南針圖示重新觀看。",
  "Close the tour": "關閉導覽",
  "Step {n} of {total}": "第 {n} 步，共 {total} 步",
  "Skip tour": "跳過導覽",
  "Back": "上一步",
  "Next": "下一步",
  "Finish": "完成",
  "1. Connect your AI": "1. 連接你的 AI",
  "Open Config and pick the AI CLI already on this computer, such as Claude Code. Scoring jobs and tailoring resumes run on it. Until one is connected you can browse, but nothing gets scored.":
    "打開「設定」，選擇這台電腦上已安裝的 AI CLI，例如 Claude Code。評估職缺、客製化履歷都靠它執行。還沒連接之前可以瀏覽，但不會評分。",
  "2. Add your resume": "2. 放上你的履歷",
  "Paste your resume or drop a .md / .txt file. Every score and every tailored resume is built from it, and nothing is ever added that it does not say.":
    "貼上履歷，或拖進 .md / .txt 檔。所有評分和客製化履歷都以它為依據，履歷沒寫的內容絕不會被加進去。",
  "3. Tell it what you want": "3. 告訴它你想找什麼",
  "Ask the assistant to set up your target roles, salary and location. Answer in plain language; it writes the settings files for you and shows each change before saving it.":
    "請助理幫你設定目標職位、薪資和地點。用一般的話回答就好，它會幫你寫設定檔，每次存檔前都會先給你看改了什麼。",
  "4. Choose companies to watch": "4. 選擇要關注的公司",
  "Portals lists the companies and job keywords to scan. Scans put new openings in your Inbox for free; only scoring one uses tokens.":
    "「職缺來源」列出要掃描的公司和職缺關鍵字。掃描到的新職缺會免費放進 Inbox，只有評分時才會用到 token。",
  "5. Score a job": "5. 評估一個職缺",
  "Paste a job link here. You get a fit score, a report on why, and a resume tailored to that posting. Below 4.0/5 it recommends not applying.":
    "在這裡貼上職缺網址，會得到適配分數、說明原因的報告，以及針對這個職缺客製化的履歷。分數低於 4.0/5 時會建議你不要投遞。",
  "6. Track every application": "6. 追蹤每一個應徵",
  "Pipeline holds every job you scored. After you apply yourself, change its status here: Applied, Interview, Offer or Rejected. career-fetch never submits anything for you.":
    "「求職流程」收錄所有評估過的職缺。你自己投遞後，在這裡改狀態：已投遞、面試、錄取或未錄取。career-fetch 絕不會替你送出任何申請。",
  "7. Follow up on time": "7. 準時追蹤",
  "Follow-ups lists applications that went quiet and are due a nudge, with a draft you can edit and send yourself.":
    "「追蹤提醒」列出投遞後沒有回音、該去追問的應徵，並附上草稿，讓你修改後自己寄出。",
  "8. Start each day on Today": "8. 每天從「今日」開始",
  "Today gathers what needs you now: new openings, follow-ups due, and roles waiting for your decision.":
    "「今日」彙整你現在需要處理的事：新職缺、到期的追蹤，以及等你決定的職位。",
  "9. That's the loop": "9. 這就是完整流程",
  "Replay this tour any time with the compass icon at the bottom of the sidebar. To switch the interface to Traditional Chinese, use the globe icon next to it.":
    "之後隨時可以點側邊欄底部的指南針圖示重看這個導覽。要把介面切換成繁體中文，點它旁邊的地球圖示。",

  // ── First-run home ────────────────────────────────────────────────────
  "local-first · your machine": "本機優先 · 只在你的電腦上",
  "Drop your resume. See who's hiring you in 60 seconds.": "放上你的履歷，60 秒內看看誰在找你。",
  "No account. Paste text or drop a .md / .txt file to start. A PDF needs an AI CLI in <cfg>Config</cfg> first. The market scan is <b>free</b>. You only spend tokens when you choose to score a role.":
    "不用註冊帳號。貼上文字或拖進 .md / .txt 檔就能開始。PDF 需要先在<cfg>設定</cfg>連接 AI CLI。市場掃描<b>免費</b>，只有你選擇評估某個職位時才會花 token。",
  "Let's finish setting you up": "完成你的設定",
  "career-fetch works best when it knows you. We still need {items}. <b>No YAML to edit</b> — answer in plain language and the assistant writes it for you.":
    "career-fetch 越了解你，效果越好。還需要：{items}。<b>不用自己改 YAML</b>，用一般的話回答，助理會幫你寫好。",
  "Set me up with the assistant": "請助理幫我設定",
  "Connect your AI CLI to get started": "先連接你的 AI CLI",
  "Connect your AI CLI": "連接你的 AI CLI",
  "Choose file": "選擇檔案",
  "Converted with your configured AI CLI.": "使用你設定的 AI CLI 轉換。",
  "Search": "搜尋",
  "LinkedIn job alerts": "LinkedIn 職缺通知",
  "Read my resume": "讀取我的履歷",
  "Reading your resume…": "正在讀取你的履歷…",
  "Save & find my matches": "儲存並找出適合我的職缺",
  "Saving…": "儲存中…",
  "Start over": "重新開始",
  "Nothing is saved until you click Save.": "按下儲存之前，不會存任何東西。",
  "Upload resume file": "上傳履歷檔案",
  "Paste your resume here — or drop a PDF, TeX or Markdown file below. We'll convert it to resume.md.":
    "在這裡貼上你的履歷，或把 PDF、TeX、Markdown 檔拖到下方，我們會把它轉成 resume.md。",
  "Here's your resume — review and save": "這是你的履歷，確認後儲存",

  // ── Canonical tracker statuses (display only; the tracker keeps English) ──
  "Evaluated": "已評估",
  "Speculative": "主動提案",
  "Applied": "已投遞",
  "Responded": "已回覆",
  "Assessment": "測驗中",
  "Interview": "面試",
  "Offer": "錄取",
  "Hired": "已到職",
  "Rejected": "未錄取",
  "Discarded": "已放棄",
  "SKIP": "略過",

  // ── Anonymous install count (usage-consent.tsx) ──
  "Help count career-fetch users?": "幫忙統計 career-fetch 的使用人數？",
  "career-fetch can send one anonymous count, once per install, so the project knows how many people use it.": "career-fetch 可以送出一次匿名計數（每次安裝只送一次），讓專案知道有多少人在使用。",
  "It sends only \"+1\": no name, email, resume, jobs or settings.": "只會送出「+1」：不含姓名、email、履歷、職缺或任何設定。",
  "The server that receives it sees your IP address, as any website does. It does not store it.": "收到計數的伺服器會看到你的 IP 位址，跟瀏覽任何網站一樣，但不會儲存。",
  "It is sent once. Saying no sends nothing, and the app works the same either way.": "只送一次。選「不要」就什麼都不送，兩種選擇的功能完全一樣。",
  "Your answer could not be saved. Try again.": "無法儲存你的選擇，請再試一次。",
  "No thanks": "不要，謝謝",
  "Yes, count me": "好，算我一個",

  // ── Explore: match level, salary, workplace, employment type ──
  "Perfect fit": "完美契合",
  "High fit": "高度契合",
  "Medium fit": "中度契合",
  "Low fit": "低度契合",
  "Perfect": "完美",
  "High": "高",
  "Medium": "中",
  "Low": "低",
  "title only": "僅依職稱",
  "Free estimate: 40% posting title vs your target roles, 60% the posting's skills vs your resume and verified master profile.": "免費估算：40% 比對職稱與你的目標職位，60% 比對職缺要求的技能與你的履歷及已確認的完整經歷。",
  "Free estimate from the title only: the posting's description could not be read or names too few skills.": "僅依職稱的免費估算：讀不到職缺說明，或說明列出的技能太少。",
  "Not an evaluation. Evaluate gives the real A–F score.": "這不是正式評估。按「評估」才會得到真正的 A–F 分數。",
  "You have: {skills}": "你具備：{skills}",
  "Not in your experience: {skills}": "你的經歷中沒有：{skills}",
  "no salary listed": "沒寫薪資",
  "Remote": "遠端",
  "Hybrid": "混合",
  "On-site": "進辦公室",
  "Full-time": "全職",
  "Part-time": "兼職",
  "Contract": "約聘",
  "Temporary": "臨時",
  "Internship": "實習",
  "Best match first": "最契合的在前",
  "Weakest match first": "最不契合的在前",
  "Salary range": "薪資範圍",
  "annual USD; postings with no salary are kept and labeled": "年薪（美元）；沒寫薪資的職缺會保留並標示",
  "Minimum salary": "最低薪資",
  "Maximum salary": "最高薪資",
  "No minimum": "不限下限",
  "No maximum": "不限上限",
  "to": "至",
  "Workplace": "工作地點型態",
  "Employment type": "雇用類型",
  "any": "不限",
  "A posting that doesn't say its workplace or employment type is kept.": "沒寫工作型態或雇用類型的職缺會保留。",
  "Only these companies": "只看這些公司",
  "empty = any company": "留空 = 不限公司",
  "Skip these companies": "排除這些公司",
  "Stripe, Datadog…": "Stripe、Datadog…",
  "A company you left…": "你離開過的公司…",

  // ── Explore: keywords from your experience (keyword-suggestions.tsx) ──
  "Suggested from your experience": "根據你的經歷建議",
  "Core: roles you've held or target": "核心：你做過或想找的職位",
  "Related: your skills fit": "相關：你的技能也符合",
  "Stretch: a step up or sideways": "延伸：往上一級或橫向發展",
  "From: {source}": "來源：{source}",
  "Use your salary range: {range}": "套用你的薪資範圍：{range}",
  "Salary set from your profile": "已套用你設定的薪資範圍",
  "Related and stretch are search terms only, not claims about your experience.": "「相關」和「延伸」只是搜尋用的關鍵字，不代表你有這些經歷。",
};
