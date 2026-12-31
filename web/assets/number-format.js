// CSV 數值的易讀顯示（docs/design/number-display.md）的純函數：按列名認出金額、比例、時長等，把儲存格的原始字串換成易讀的文字。
// 不依賴 DOM，也不翻譯：文檔卡片、側欄預覽、附件頁、交互圖表和測試用的是同一份。
//   columnRule(name)          列名 → 規則（只看列名，不看儲存格，所以換頁、載入更多都不會變）
//   effectiveRule(name, set)  加上讀者對這一列的手動設置
//   formatCell(raw, rule)     原始字串 → 顯示內容；sayCell(view, t) 再換成目前語言的文字
//   sortRows(rows, j, dir, rule)  按原始數值排序
//   measureFormat(measure, set)   圖表的度量列
// 數字一律用 BigInt 按十進位計算：不經過浮點，超長的整數和 1.005 這種臨界值都準確。

const tk = s => s;

/** 單位 → 字典鍵。 */
export const UNIT_TEXT = {
  yuan: tk('unit|元'), wan: tk('unit|萬元'), yi: tk('unit|億元'), pp: tk('unit|個百分點'),
  ms: tk('unit|毫秒'), s: tk('unit|秒'), min: tk('unit|分鐘'), h: tk('unit|小時'), d: tk('unit|天')
};
export const MONEY_UNITS = ['yuan', 'wan', 'yi'];
export const TIME_UNITS = ['ms', 's', 'min', 'h', 'd'];
/** 一個單位等於 10 的幾次方元。 */
const MONEY_POWER = { yuan: 0, wan: 4, yi: 8 };

// ---------------------------------------------------------------- 十進位
const NUMBER = /^([+-]?)(\d*)(?:\.(\d+))?$/;
const PERCENT_CELL = /^([^%％]*\S)\s*[%％]$/;
const MAX_DIGITS = 400;
const ten = n => 10n ** BigInt(n);

/** 純數字的字串 → { int, scale }，值是 int ÷ 10^scale；帶單位、千分位、科學計數法的都不是純數字，返回 null。 */
export function parseNumber(raw) {
  const s = String(raw ?? '').trim();
  const m = s.length > MAX_DIGITS ? null : NUMBER.exec(s);
  if (!m || !(m[2] || m[3])) return null;
  const int = BigInt((m[2] || '') + (m[3] || ''));
  return { int: m[1] === '-' ? -int : int, scale: (m[3] || '').length };
}
const abs = n => (n < 0n ? -n : n);
/** 絕對值乘 10^shift 後四捨五入到 places 位，恰好一半時遠離零；返回放大 10^places 倍的整數。 */
function rounded({ int, scale }, shift, places) {
  const e = shift + places - scale;
  if (e >= 0) return abs(int) * ten(e);
  const d = ten(-e);
  return (abs(int) * 2n + d) / (d * 2n);
}
const group = s => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fixed = (q, places) => { const s = String(q).padStart(places + 1, '0'); return places ? `${group(s.slice(0, -places))}.${s.slice(-places)}` : group(s); };

// ---------------------------------------------------------------- 列名
/** 識別用的繁簡對照：只收下面的規則用得到的字。 */
const TRAD = '編號單條碼電話數萬億佔貢獻時長鐘個點幣鎊韓銖盧臺圓歐費匯頻續繳轉週幀採樣戶張筆頁機間';
const SIMP = '编号单条码电话数万亿占贡献时长钟个点币镑韩铢卢台圆欧费汇频续缴转周帧采样户张笔页机间';
const SIMPLE = new Map([...TRAD].map((c, i) => [c, [...SIMP][i]]));
const fold = name => String(name ?? '').normalize('NFKC')
  .replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
  .toLowerCase().replace(/[^\u0000-\u007f]/g, c => SIMPLE.get(c) || c);

const SEP = /[\s_()[\]{}<>【】「」《》,;:|·、\-–—]+/;
const MONEY_TOKEN = new Map([['元', 'yuan'], ['万元', 'wan'], ['亿元', 'yi'], ['yuan', 'yuan']]);
const TIME_TOKEN = new Map([['ms', 'ms'], ['毫秒', 'ms'], ['秒', 's'], ['秒钟', 's'], ['seconds', 's'], ['分钟', 'min'], ['minutes', 'min'], ['小时', 'h'], ['hours', 'h'], ['天', 'd'], ['days', 'd']]);
// 標識符：全是數字也不縮放、不分組
const IDENTIFIER = /(?:[号码]|电话|手机|日期|时间戳)$|(?:^|[^a-z])(?:id|sku|code|barcode|no|phone|tel|mobile|date|version|timestamp|uuid|guid)$/;
const TIMESTAMP = /时间戳|timestamp/;
const FOREIGN = /美元|美金|日元|日圆|欧元|港元|港币|英镑|韩元|韩币|台币|新元|新币|澳元|澳币|加元|泰铢|卢布|卢比|越南盾|外币|原币|[$€£₩₫₽₹฿]|(?:^|[^a-z])(?:usd|eur|jpy|hkd|gbp|krw|twd|sgd|aud|cad|thb|rub|inr|myr|vnd|php|idr)(?![a-z])/;
// 不是百分比的「率」：物理量、匯率、倍數，以及單位不只一種寫法的（費率可以是每公斤幾元，周轉率可以是幾次）
const NOT_RATIO = /(?:[频速汇功效倍斜曲心帧码]|比特|波特|采样|刷新|分辨|折射|电阻|周转|市盈|市净|市销|[百千万]分|(?<![付续退免缴欠])费)率$/;
const COUNT = /(?:数量|人数|人次|次数|行数|件数|个数|箱数|户数|台数|张数|条数|笔数|票数|页数|sku_?数)$|(?:^|[^a-z])(?:qty|quantity|count|cnt)$/;
const FINE_RATIO = /[‰‱]|基点|千分|万分|(?:^|[^a-z])bps?(?![a-z])/;

const text = why => ({ kind: 'text', why });
const cache = new Map();

/**
 * 列名 → 規則。kind：
 *   money { in }、ratio { in: decimal | percent }、pp、duration { unit }、count；
 *   text { why }：identifier 標識符、conflict 單位互相矛盾或不支持、unknown 看不出來。都顯示原文。
 */
export function columnRule(name) {
  const key = String(name ?? '');
  if (!cache.has(key)) {
    if (cache.size >= 2000) cache.clear();
    cache.set(key, recognize(key));
  }
  return cache.get(key);
}

function recognize(name) {
  const s = fold(name);
  // 括號裡多半是單位或說明：「到場率（去年）」看括號外面的
  const core = (s.replace(/\([^()]*\)|\[[^[\]]*\]|【[^【】]*】/g, ' ').trim() || s).replace(/^[\s_\-:]+|[\s_\-:]+$/g, '');
  if (IDENTIFIER.test(core) || TIMESTAMP.test(core)) return text('identifier');
  // 「元/件」「件/小時」這種複合單位是一整個詞，不會當成元或小時
  const tokens = s.split(SEP).map(x => x.replace(/^(?:单位|人民币|rmb|cny)(?=.)/, '')).filter(Boolean);
  const last = tokens[tokens.length - 1];
  const money = [...new Set(tokens.map(x => MONEY_TOKEN.get(x)).filter(Boolean))];
  const time = TIME_TOKEN.get(last) || null;
  const pp = tokens.includes('pp') || tokens.some(x => x.endsWith('百分点'));
  // 「95%分位」的 % 是數字的一部分，不是單位
  const percent = /(?:^|[^\d\s])\s*%/.test(s) || tokens.some(x => x.endsWith('百分数') || x === 'percent' || x === 'percentage');
  // 去掉單位後的最後一個詞：「費用率_元」的名稱是比率、單位是元，互相矛盾
  const stem = core.split(SEP).filter(x => x && !MONEY_TOKEN.has(x) && !TIME_TOKEN.has(x)).pop() || '';
  const ratio = /(?:率|占比|比例)$/.test(stem) && !NOT_RATIO.test(stem);
  const units = money.length + (time ? 1 : 0) + (pp ? 1 : 0) + (percent ? 1 : 0);
  if (units > 1 || FINE_RATIO.test(s) || (money.length && (FOREIGN.test(s) || ratio)) || (time && ratio)) return text('conflict');
  if (pp) return { kind: 'pp' };
  if (percent) return { kind: 'ratio', in: 'percent' };
  if (ratio) return { kind: 'ratio', in: 'decimal' };
  if (money.length) return { kind: 'money', in: money[0], out: 'auto' };
  if (time) return { kind: 'duration', unit: time };
  if (core.includes('/')) return text('unknown');
  if (/天数$/.test(core)) return { kind: 'duration', unit: 'd' };
  if (COUNT.test(core)) return { kind: 'count' };
  return text('unknown');
}

// ---------------------------------------------------------------- 手動設置
/** 手動設置 → 規則；存的內容不認識（別的版本寫的、被改壞了）時返回 null，當作沒有設置。 */
export function manualRule(set) {
  switch (set?.k) {
    case 'text': return text('manual');
    case 'money': return MONEY_UNITS.includes(set.in) && ['auto', ...MONEY_UNITS].includes(set.out) ? { kind: 'money', in: set.in, out: set.out } : null;
    case 'ratio': return set.in === 'decimal' || set.in === 'percent' ? { kind: 'ratio', in: set.in } : null;
    case 'pp': return { kind: 'pp' };
    case 'count': return { kind: 'count' };
    case 'days': return { kind: 'duration', unit: 'd' };
    case 'duration': return TIME_UNITS.includes(set.unit) ? { kind: 'duration', unit: set.unit } : null;
    default: return null;
  }
}
/** 規則 → 手動設置的寫法（設置對話框用來預填）。 */
export const settingOf = r => (r.kind === 'money' ? { k: 'money', in: r.in, out: r.out } : r.kind === 'ratio' ? { k: 'ratio', in: r.in } : r.kind === 'duration' ? (r.unit === 'd' ? { k: 'days' } : { k: 'duration', unit: r.unit }) : { k: r.kind });

export function effectiveRule(name, set = null) {
  const manual = manualRule(set);
  return manual ? { ...manual, manual: true } : columnRule(name);
}

const TAIL = {
  money: '[万萬亿億]?元|yuan', ratio: '%|％|百分[数數]|percent|percentage', pp: '(?:[个個])?百分[点點]|pp',
  duration: 'ms|毫秒|秒[钟鐘]?|seconds|分[钟鐘]|minutes|小[时時]|hours|天|days'
};
/** 易讀模式的表頭：去掉末尾獨立寫出的單位（單位已經跟著數字走）。看不出來、或讀者改成別的格式時照原樣。 */
export function headerText(name, rule) {
  const auto = columnRule(name);
  const same = rule.kind === auto.kind && rule.in === auto.in && rule.unit === auto.unit;
  if (!same || !TAIL[rule.kind]) return name;
  const unit = `(?:[单單]位[:：]?\\s*)?(?:${TAIL[rule.kind]})`;
  const m = new RegExp(`^(.*[^\\s_\\-:：])(?:\\s*[（([【]\\s*${unit}\\s*[）)\\]】]|[\\s_\\-:：]+${unit}|(?<=\\D)[%％])\\s*$`, 'i').exec(name);
  return m ? m[1] : name;
}
/** 整張表的表頭；去掉單位後和別的列撞名的保留原名（「金額_元」和「金額_美元」不能都叫「金額」）。 */
export function headerTexts(names, rules) {
  const out = names.map((n, j) => headerText(n, rules[j]));
  const seen = new Map();
  out.forEach((x, j) => { for (const y of new Set([x, names[j]])) seen.set(y, (seen.get(y) || 0) + 1); });
  return out.map((x, j) => (x !== names[j] && seen.get(x) > 1 ? names[j] : x));
}

// ---------------------------------------------------------------- 顯示
const asIs = raw => ({ k: 'raw', s: raw });
const EMPTY = { k: 'empty' };
const num = (neg, s, unit) => ({ k: 'num', s: neg ? `-${s}` : s, unit });
const tiny = (neg, unit) => ({ k: 'tiny', neg, s: '0.01', unit });

function percentView(v, shift) {
  if (v.int === 0n) return num(false, '0', 'percent');
  // 絕對值不足 0.01%：int × 10^shift ÷ 10^scale < 0.01
  if (abs(v.int) * ten(shift + 2) < ten(v.scale)) return tiny(v.int < 0n, 'percent');
  return num(v.int < 0n, fixed(rounded(v, shift, 2), 2), 'percent');
}
function moneyView(v, rule) {
  if (v.int === 0n) return num(false, '0', null);
  const show = u => rounded(v, MONEY_POWER[rule.in] - MONEY_POWER[u], 2);
  let unit = rule.out;
  if (unit === 'auto') {
    // 捨入後夠到下一個單位就用下一個單位，用原始值重算：9999.995 元是 1.00 萬元，不是 10,000.00 元
    unit = show('yuan') < 1000000n ? 'yuan' : show('wan') < 1000000n ? 'wan' : 'yi';
  }
  const q = show(unit);
  return q === 0n ? tiny(v.int < 0n, unit) : num(v.int < 0n, fixed(q, 2), unit);
}
function plainView(v, unit) {
  const q = rounded(v, 0, 2);
  if (q === 0n && v.int !== 0n) return tiny(v.int < 0n, unit);
  return num(v.int < 0n, fixed(q, 2), unit);
}
function countView(v) {
  const s = String(abs(v.int)).padStart(v.scale + 1, '0');
  const cut = s.length - v.scale;
  const frac = s.slice(cut).replace(/0+$/, '');
  return num(v.int < 0n, group(s.slice(0, cut)) + (frac ? `.${frac}` : ''), null);
}

/** 儲存格的值：帶 % 的按百分數，返回 { v, percent }；不是數字時 v 為 null。 */
function valueOf(raw) {
  const m = PERCENT_CELL.exec(String(raw ?? '').trim());
  return m ? { v: parseNumber(m[1]), percent: true } : { v: parseNumber(raw), percent: false };
}

export const isBlank = raw => String(raw ?? '').trim() === '';

/**
 * 原始字串 + 規則 → 顯示內容：
 *   { k: 'raw', s } 照原樣；{ k: 'empty' } 空的；{ k: 'num', s, unit } 數字；{ k: 'tiny', neg, s, unit } 小到會顯示成 0 的非零值。
 * 帶貨幣文字、千分位、科學計數法的都照原樣，不做部分解析。
 */
export function formatCell(raw, rule) {
  const s = String(raw ?? '');
  if (isBlank(s)) return EMPTY;
  if (rule.kind === 'text' && rule.why !== 'unknown') return asIs(s);
  const { v, percent } = valueOf(s);
  if (rule.kind === 'text') return percent && v ? percentView(v, 0) : asIs(s);
  if (/^null$/i.test(s.trim())) return EMPTY;
  if (!v) return asIs(s);
  if (percent) return rule.kind === 'ratio' ? percentView(v, 0) : asIs(s);
  switch (rule.kind) {
    case 'money': return moneyView(v, rule);
    case 'ratio': return percentView(v, rule.in === 'percent' ? 0 : 2);
    case 'pp': return plainView(v, 'pp');
    case 'duration': return plainView(v, rule.unit);
    default: return countView(v);
  }
}

/** 單位的文字，連同和數字之間的空格。unit 是單位代碼，或圖表作者寫的 { label }。 */
export const unitText = (unit, t) => (!unit ? '' : unit === 'percent' ? '%' : ` ${unit.label ?? t(UNIT_TEXT[unit])}`);
/** 顯示內容 → 文字。t 是介面的翻譯函數。 */
export function sayCell(view, t) {
  if (view.k === 'raw') return view.s;
  if (view.k === 'empty') return '—';
  const u = unitText(view.unit, t);
  if (view.k === 'num') return view.s + u;
  return view.neg ? `-${view.s}${u} < ${t(tk('unit|值'))} < 0${u}` : `<${view.s}${u}`;
}

// ---------------------------------------------------------------- 排序
const collate = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/**
 * 按第 j 列排序，返回新的陣列（rows 的每一項是 { r: 儲存格, … }）。和易讀、原值無關，切換顯示不會換順序。
 *   認得出的數值列：按原始數值，空的和不是數字的一直在最後；
 *   標識符、手動設成原文的：按文字；
 *   看不出來的：純數字按數值，其他文字按文字，空的在最後。
 * 相等的保持原來的先後（降序也是）。
 */
export function sortRows(rows, j, dir, rule) {
  const asText = rule.kind === 'text' && (rule.why === 'identifier' || rule.why === 'manual');
  const items = rows.map(x => {
    const raw = String(x.r[j] ?? '');
    if (isBlank(raw)) return { x, g: 2 };
    if (asText) return { x, g: 1, raw };
    const { v, percent } = valueOf(raw);
    if (v && (!percent || rule.kind === 'ratio' || rule.kind === 'text')) {
      const shift = percent && !(rule.kind === 'ratio' && rule.in === 'percent') ? 2 : 0;
      return { x, g: 0, int: v.int, scale: v.scale + shift };
    }
    return { x, g: rule.kind === 'text' ? 1 : 2, raw };
  });
  const scale = items.reduce((m, i) => Math.max(m, i.scale || 0), 0);
  for (const i of items) if (i.g === 0) i.v = i.int * ten(scale - i.scale);
  return items.sort((a, b) => {
    if (a.g === 2 || b.g === 2) return a.g - b.g;
    if (a.g !== b.g) return (a.g - b.g) * dir;
    return (a.g ? collate(a.raw, b.raw) : a.v < b.v ? -1 : a.v > b.v ? 1 : 0) * dir;
  }).map(i => i.x);
}

// ---------------------------------------------------------------- 圖表的度量
/**
 * 圖表的度量列怎麼顯示。measure 是圖表配置的 { column, unit }；度量是非負整數的合計。
 * 單位先看配置寫的，再看列名；兩邊寫了不同的單位時不換算，照作者寫的單位顯示。
 * 比例和百分點不能相加，手動設成這兩種的對圖表不適用。返回 { rule, base }：base 是沒有縮放的合計的單位。
 */
export function measureFormat({ column, unit = null }, set = null) {
  const explicit = r => (r.kind === 'money' || r.kind === 'duration' ? r : null);
  const manual = manualRule(set);
  const byName = explicit(columnRule(column));
  const byUnit = unit ? explicit(columnRule(`(${unit})`)) : null;
  const codeOf = r => (r.kind === 'money' ? r.in : r.unit);
  if (manual && explicit(manual)) return { rule: { ...manual, manual: true }, base: codeOf(manual) };
  const base = unit ? { label: unit } : byName ? codeOf(byName) : null;
  if (manual?.kind === 'text' || manual?.kind === 'count') return { rule: { ...manual, manual: true }, base };
  if (byUnit && (!byName || codeOf(byName) === codeOf(byUnit))) return { rule: byUnit, base: codeOf(byUnit) };
  if (byName && !unit) return { rule: byName, base };
  return { rule: { kind: 'count' }, base };
}
/** 合計 → 顯示內容。數量和原文帶上作者寫的單位。 */
export function formatMeasure(n, { rule, base }) {
  const view = rule.kind === 'text' ? num(false, String(n), null) : formatCell(String(n), rule);
  return rule.kind === 'text' || rule.kind === 'count' ? { ...view, unit: base } : view;
}
