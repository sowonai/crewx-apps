// Stored-document vocabulary of the travel-map App, shared by the plan logic and the screen.
//
// `ko` holds the exact tokens that are persisted in trip Markdown and sent in action payloads.
// The parser and the action validators accept nothing else, so this branch is never translated and
// is used only for stored values and comparisons. `en` holds the English label the screen renders
// for the same key. Both branches always carry the same keys.
export const TOKENS = Object.freeze({
  ko: {
    basis: { total: '전체', person: '1인' },
    flight: { included: '포함', excluded: '제외' },
    category: {
      lodging: '숙소',
      food: '식비',
      transit: '이동',
      activities: '체험·입장',
      other: '쇼핑·기타',
      flight: '항공',
    },
    kind: {
      home: '집', flight: '항공', airport: '공항', lodging: '숙소', rest: '휴식',
      sight: '관광', food: '식사', cafe: '카페', market: '시장', activity: '체험', sea: '바다', transit: '이동', other: '기타',
    },
    mode: { transit: '이동' },
    age: {
      under10: '10대 미만',
      teens: '10대',
      twenties: '20대',
      thirties: '30대',
      forties: '40대',
      fifties: '50대',
      sixties: '60대',
      seventiesPlus: '70대 이상',
      unknown: '미정',
    },
    dates: { undecided: '미정' },
    // Transport names that authors commonly write; used only to pick a color or a glyph.
    modeHint: {
      limousine: '공항 리무진',
      airRail: '공항철도',
      line6: '6호선',
      taxi: '택시',
      nightBus: '심야 버스',
      grab: '그랩',
      rental: '렌터카',
      plane: '비행기',
      walk: '도보',
      railWord: '철도',
      lineWord: '호선',
      busWord: '버스',
      limousineWord: '리무진',
    },
  },
  en: {
    basis: { total: 'Total', person: 'Per person' },
    flight: { included: 'Included', excluded: 'Excluded' },
    category: {
      lodging: 'Lodging',
      food: 'Food',
      transit: 'Transit',
      activities: 'Activities',
      other: 'Shopping & other',
      flight: 'Flight',
    },
    kind: { home: 'Home', flight: 'Flight', airport: 'Airport', lodging: 'Lodging', rest: 'Rest', sight: 'Sightseeing', food: 'Meal', cafe: 'Cafe', market: 'Market', activity: 'Activity', sea: 'Beach', transit: 'Transit', other: 'Other' },
    mode: { transit: 'Transit' },
    age: {
      under10: 'Under 10',
      teens: 'Teens',
      twenties: '20s',
      thirties: '30s',
      forties: '40s',
      fifties: '50s',
      sixties: '60s',
      seventiesPlus: '70+',
      unknown: 'Not specified',
    },
    dates: { undecided: 'Dates not set' },
    modeHint: {
      limousine: 'Airport limousine',
      airRail: 'Airport rail',
      line6: 'Line 6',
      taxi: 'Taxi',
      nightBus: 'Night bus',
      grab: 'Grab',
      rental: 'Rental car',
      plane: 'Flight',
      walk: 'Walk',
      railWord: 'rail',
      lineWord: 'subway',
      busWord: 'bus',
      limousineWord: 'limousine',
    },
  },
});

export const STORED = TOKENS.ko;
export const LABELS = TOKENS.en;

// The copy of the shared view and of the share lines, in the person's language (hostContext.locale). It sits in this
// paired map, next to the stored tokens, so the screen source keeps no Korean text. Both branches carry the same keys.
export const VIEW_COPY = Object.freeze({
  en: {
    share: 'Share',
    shareBusy: 'Another share sheet is open',
    shareFailed: 'Could not share this trip',
    shareOff: 'Sharing is not turned on in this window. Ask the person to turn it on, then reopen the App.',
    viewFailed: "This trip can't be opened",
  },
  ko: {
    share: '공유',
    shareBusy: '다른 공유 창이 열려 있어요',
    shareFailed: '공유하지 못했어요',
    shareOff: '이 창에서는 공유 기능이 꺼져 있어요. 공유를 켠 뒤 앱을 다시 열어 주세요.',
    viewFailed: '이 여행을 열 수 없어요',
  },
});

// The settlement's copy, in the person's language: the group-chat message, a receipt of who bought what, and the few messages the
// settle screen shows after a copy. {placeholders} are filled in by the screen (ui/logic.mjs); a value is never read as HTML.
// Both branches carry the same keys.
export const SETTLE_COPY = Object.freeze({
  en: {
    heading: '[{title} settlement]',
    paid: '{name} paid {amount}',
    item: '- {name} {amount}',
    split: ' (shared by {names})',
    total: 'Total {total} ÷ {people} people = {each} each',
    totalAverage: 'Total {total} · {people} people · {each} average each',
    extra: '{amount} left over went to {names}',
    shares: 'Each share: {list}',
    pair: '{name} {amount}',
    leftOut: 'Left out because nobody is named as the payer',
    toSend: 'To send',
    transfer: '{from} → {to} {amount}',
    sent: ' (sent)',
    none: 'Nobody needs to send money.',
    more: '{count} more costs are on the screen.',
    money: '₩{amount}',
    copied: 'Message copied.',
    blocked: 'Copying is blocked here. Select the text in the preview and copy it.',
  },
  ko: {
    heading: '[{title} 정산]',
    paid: '{name} 낸 돈 {amount}',
    item: '- {name} {amount}',
    split: ' ({names} 나눔)',
    total: '합계 {total} ÷ {people}명 = 1인 {each}',
    totalAverage: '합계 {total} · {people}명 · 1인 평균 {each}',
    extra: '남는 {amount}은 {names} 몫',
    shares: '각자 몫: {list}',
    pair: '{name} {amount}',
    leftOut: '낸 사람을 정하지 못해 뺀 것',
    toSend: '보낼 돈',
    transfer: '{from} → {to} {amount}',
    sent: ' (보냄)',
    none: '서로 보낼 돈이 없어요',
    more: '외 {count}건은 화면에서 확인하세요',
    money: '{amount}원',
    copied: '카톡 문구를 복사했어요.',
    blocked: '여기서는 복사가 막혀 있어요. 아래 미리보기에서 글을 선택해 복사하세요.',
  },
});

// Option lists in the order the screen offers them.
export const BASIS_VALUES = Object.freeze([STORED.basis.total, STORED.basis.person]);
export const FLIGHT_VALUES = Object.freeze([STORED.flight.excluded, STORED.flight.included]);
export const CATEGORY_VALUES = Object.freeze(Object.values(STORED.category));
export const AGE_VALUES = Object.freeze(Object.values(STORED.age));

// Sum-bar order; `id` is also the CSS class suffix of each category.
export const BUDGET_CATEGORY_KEYS = Object.freeze(['flight', 'lodging', 'food', 'transit', 'activities', 'other']);

// English label for a stored token, or the value itself when the author wrote something else.
export function labelFor(group, storedValue) {
  const key = Object.keys(STORED[group] || {}).find(name => STORED[group][name] === storedValue);
  return key ? LABELS[group][key] : storedValue;
}

function includesToken(text, token) {
  return String(text || '').toLowerCase().includes(String(token).toLowerCase());
}

function hintMatches(mode, key) {
  return includesToken(mode, STORED.modeHint[key]) || includesToken(mode, LABELS.modeHint[key]);
}

const MODE_COLORS = [
  ['limousine', '#0b8bd3'],
  ['airRail', '#0a5bb0'],
  ['line6', '#b86b2a'],
  ['taxi', '#e39a00'],
  ['nightBus', '#25306b'],
  ['grab', '#00a152'],
  ['rental', '#7a4ad8'],
  ['plane', '#6a4bd6'],
  ['walk', '#9099a5'],
];

export function modeColor(mode = '') {
  const entry = MODE_COLORS.find(([key]) => hintMatches(mode, key));
  return entry?.[1] || '#5b6675';
}

export function modeGlyph(mode = '') {
  if (hintMatches(mode, 'railWord') || hintMatches(mode, 'lineWord')) return '▰';
  if (hintMatches(mode, 'taxi')) return '◆';
  if (hintMatches(mode, 'busWord') || hintMatches(mode, 'limousineWord')) return '▰';
  return '●';
}

function escapeAttribute(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

// <option> list whose `value` is always the stored token and whose visible text is the English label.
export function optionsMarkup(group, values, selected) {
  return values.map(value => `<option value="${escapeAttribute(value)}"${value === selected ? ' selected' : ''}>${escapeAttribute(labelFor(group, value))}</option>`).join('');
}
