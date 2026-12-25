import { isAiDirectedField } from "./ai-directed-field.mjs";
import { isSensitiveQuestion } from "./sensitive-questions.mjs";
import { MAX_QUESTION_CHARS, MAX_ANSWER_CHARS, wordCapFrom } from "./questions.mjs";

export function reusableQuestion(label) {
  if (typeof label !== "string" || label.length > MAX_QUESTION_CHARS) return null;
  const question = label.trim().replace(/\s+/gu, " ");
  if (!question || isSensitiveQuestion(question) || isAiDirectedField({ label: question })) return null;
  if (/簽證|工作許可|工作授權|工作權|薪|工資|報酬|國籍|性別|種族|身心障礙|退伍|同意|聲明|密碼|身分證|護照|出生|password|passcode|social security|passport|date of birth|\b(?:ssn|wages?|pay|legal declaration|i certify|i declare)\b/i.test(question)) return null;
  return question;
}

export function validReusableAnswer(question, answer) {
  if (typeof answer !== "string" || !answer.trim() || answer.length > MAX_ANSWER_CHARS ||
      /^needs your confirmation[.!]?$/i.test(answer.trim())) return false;
  const cap = wordCapFrom(question);
  return !cap || answer.trim().split(/\s+/u).length <= cap;
}

// Numeric and free-text slots are closed vocabularies, not catch-alls for
// trailing conditions ("London without assistance", "Java in production").
const places = new Set([
  "taipei", "new taipei", "hsinchu", "taichung", "tainan", "kaohsiung", "taoyuan",
  "tokyo", "osaka", "singapore", "hong kong", "london", "berlin", "paris", "amsterdam",
  "new york", "san francisco", "seattle", "austin", "boston", "toronto", "sydney",
  "台北", "新北", "桃園", "新竹", "台中", "台南", "高雄", "東京", "大阪", "新加坡", "香港", "倫敦", "柏林", "巴黎", "紐約",
]);
const technologies = new Set([
  "python", "java", "javascript", "typescript", "go", "rust", "c", "c++", "c#", ".net",
  "ruby", "swift", "kotlin", "php", "scala", "sql", "postgresql", "mysql", "react",
  "react native", "vue", "angular", "node.js", "aws", "azure", "gcp", "kubernetes", "docker",
]);
const numbers = ["", "one", "two", "three", "four", "five", "six", "seven"];
function days(count) {
  if (count === undefined) return null;
  if (/^[1-7]$/.test(count)) return Number(count);
  return count.length > 1 ? numbers.indexOf(count) : "〇一二三四五六七".indexOf(count.replace("兩", "二"));
}

function startDate(q) {
  if (/^when (?:(?:can|could) you|are you (?:available|able) to|would you be able to) start(?: work)?$/.test(q)
      || /^(?:(?:(?:what|when) is (?:your |the )?)?earliest (?:possible |available )?start date|start date)$/.test(q)
      || /^(?:(?:what|when) is )?the earliest (?:date )?you can start(?: work)?$/.test(q)
      || /^(?:最早|最快)?(?:(?:可|能|可以)?(?:到職|報到)(?:日|日期)|(?:何時|哪天|哪一天|什麼時候)(?:可|能|可以)?(?:到職|報到))$/.test(q)) {
    return { type: "start-date" };
  }
  const en = q.match(/^(?:can you|could you|are you available to|are you able to) start(?: work)? (on|by|before|after) (\d{4}-\d{2}-\d{2})$/);
  const zh = q.match(/^(?:可以|能|可)在(\d{4}-\d{2}-\d{2}|\d{4}年\d{1,2}月\d{1,2}日)(前|後|當天)?(?:到職|報到)嗎$/);
  if (!en && !zh) return null;
  const boundary = en ? en[1] : zh[2] || "當天";
  const date = en ? en[2] : zh[1].replace(/年(\d+)月(\d+)日/, (_, m, d) => `-${m.padStart(2, "0")}-${d.padStart(2, "0")}`);
  if (!Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date)) return null;
  return { type: "start-date", boundary, date };
}

function notice(q) {
  if (/^(?:(?:what is|how long is) your )?(?:current )?notice period$|^how much notice (?:must you|do you (?:need|have) to) give$/.test(q)
      || /^(?:離職)?通知期(?:是|為|有)?(?:多久|多長)?$/.test(q)) return { type: "notice", unit: null };
  const en = q.match(/^notice period (?:in (days|weeks|months)|\((?:in )?(days|weeks|months)\))$/)
    || q.match(/^how many (days|weeks|months)(?: is your notice period|(?: of|['’])? notice (?:must you|do you (?:need|have) to) give)$/);
  if (en) return { type: "notice", unit: en[1] || en[2] };
  const zh = q.match(/^(?:需要)?幾(天|週|周|個月)(?:離職)?通知期$/)
    || q.match(/^(?:離職)?通知期(?:(?:為|是)?幾(天|週|周|個月)|\((天|週|周|月)\))$/);
  if (!zh) return null;
  const unit = { 天: "days", 週: "weeks", 周: "weeks", 個月: "months", 月: "months" }[zh[1] || zh[2]];
  return { type: "notice", unit };
}

function relocation(q) {
  const en = q.match(/^(?:are you|would you be) (willing to|unwilling to|not willing to|open to) (?:relocate|move(?= to )|relocating|relocation)(?: to ([a-z ]{2,30}))?$/);
  const zh = q.match(/^(?:是否)?(不)?願意(?:搬家|搬遷|搬(?=到|至))(?:(?:到|至)([\u4e00-\u9fff]{2,6}?))?嗎?$/);
  if (!en && !zh) return null;
  const place = (en ? en[2] : zh[2]) || null;
  if (place && !places.has(place)) return null;
  const negative = en ? /^(?:un|not)/.test(en[1]) : !!zh[1];
  return { type: "relocation", negative, place, openness: en?.[1] === "open to" };
}

function office(q) {
  const en = q.match(/^(how many days (?:a|per) week )?(can you|could you|are you able to|are you willing to|would you be willing to) (?:work in|be in|come into|come to) the (?:([a-z ]{2,30}) )?office(?: (at least |at most |exactly )?([1-7]|one|two|three|four|five|six|seven) days? (?:a|per) week)?$/);
  const zh = q.match(/^(?:(可以|能|願意|不願意)(?:每|一)(?:週|周|星期)|(?:每|一)(?:週|周|星期)(可以|能|願意|不願意))(?:進|到)([\u4e00-\u9fff]{2,6})?辦公室(至少|至多)?([1-7一二兩三四五六七幾])天嗎?$/);
  if (!en && !zh) return null;
  if (en && !!en[1] === !!en[5]) return null;
  const place = (en ? en[3] : zh[3]) || null;
  if (place && !places.has(place)) return null;
  const mode = en ? en[2] : zh[1] || zh[2];
  const count = en ? en[5] : zh[5] === "幾" ? undefined : zh[5];
  const limit = (en ? en[4] : zh[4]) || null;
  if (!count && limit) return null;
  return { type: "office-weekly", place, willing: /willing|願意/.test(mode), negative: mode === "不願意", limit, days: days(count) };
}

function experience(q) {
  const en = q.match(/^(?:how many )?years of (professional )?experience (?:do you have )?(?:with|using|in) ([a-z+#. ]{1,25})$/)
    || q.match(/^how many years of (professional )?([a-z+#. ]{1,25}) experience do you have$/);
  const simple = q.match(/^([a-z+#. ]{1,25}) experience (?:\(years\)|in years)$/)
    || q.match(/^how many years have you used ([a-z+#. ]{1,25})$/);
  const zh = q.match(/^([a-z+#. ]{1,25}) ?(工作|使用)?年資$/)
    || q.match(/^有(?:幾|多少)年 ?(?:使用 ?)?([a-z+#. ]{1,25}) ?的?(工作)?經驗$/)
    || q.match(/^使用 ?([a-z+#. ]{1,25}) ?(?:幾|多少)年$/);
  const technology = (en?.[2] || simple?.[1] || zh?.[1])?.trim();
  if (!technologies.has(technology)) return null;
  return { type: "years-specific", technology, professional: !!en?.[1] || zh?.[2] === "工作" };
}

// Consume the whole label. Unknown modifiers, multiple questions, stories
// and untested question types are not an automatic reuse opportunity.
export function questionShape(label) {
  const text = reusableQuestion(label);
  if (!text) return null;
  const q = text.toLowerCase().replace(/[（）：？０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s*\*$/, "").replace(/\s*[?.:。]$/, "").replace(/臺/g, "台")
    .replace(/^(?:請問[，, ]?)?(?:你|您)?的?/, "");
  return startDate(q) || notice(q) || relocation(q) || office(q) || experience(q);
}

// Preserve the existing manual editor lookup. It never qualifies for
// automatic reuse, even on an exact match.
export function mayShareQuestion(label) {
  return !!questionShape(label) || /^which editor do you (?:use|avoid)\??$/i.test(reusableQuestion(label) || "");
}
