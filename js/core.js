// 不碰畫面的純函式，方便在 tests/ 裡單獨測試。

const EARTH_RADIUS_M = 6371000;
const MAX_ACCURACY_BONUS_M = 100;

export const photoUrl = (query) => `https://www.google.com/search?udm=2&q=${encodeURIComponent(query)}`;

export function distanceMeters(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function sortByDistance(position, places) {
  return places
    .map((place) => ({ place, distance: distanceMeters(position, place) }))
    .sort((a, b) => a.distance - b.distance);
}

// 巷弄裡 GPS 常會飄，所以把誤差納入判斷；但設上限，避免誤差很大時亂認景點。
export function findArrival(position, places) {
  const bonus = Math.min(position.accuracy || 0, MAX_ACCURACY_BONUS_M);
  const hit = sortByDistance(position, places).find(
    ({ place, distance }) => distance <= place.radius + bonus
  );
  return hit ? hit.place : null;
}

export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} 公尺`;
  if (meters < 10000) return `${(meters / 1000).toFixed(1)} 公里`;
  return `${Math.round(meters / 1000).toLocaleString('en-US')} 公里`;
}

// Google 官方的 Maps URLs，手機有裝 Google 地圖時會直接開 app。
export function directionsUrl(query) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query)}&travelmode=walking`;
}

export function searchUrl(query) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

export function parseRoute(hash) {
  const [kind, id, section, workId] = hash.replace(/^#\/?/, '').split('/');
  if (kind === 'new') return { view: 'new' };
  if (kind === 'login') return { view: 'login' };
  if (kind === 't' && id) {
    return { view: section === 'add' || section === 'import' ? section : 'trip', tripId: id };
  }
  if (kind === 'c' && id) return { view: 'cityFood', cityId: id };
  if (kind !== 'p' || !id) return { view: 'home' };
  if (section === 'food') return { view: 'food', placeId: id };
  if (section === 'w' && workId) return { view: 'work', placeId: id, workId };
  return { view: 'place', placeId: id };
}

export function placeImages(place) {
  const list = [place.image, place.figure && place.figure.image, ...(place.highlights || []).map((h) => h.image)];
  for (const work of place.works || []) {
    list.push(work.image, ...work.details.map((d) => d.image));
  }
  return [...new Set(list.filter(Boolean))];
}

/* ---------- 旅程 ---------- */

const pad = (n) => String(n).padStart(2, '0');
const isRealDate = (y, m, d) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

// 接受 2027-02-06、2027/2/6、2/6、2月6日，後面可以帶星期；看不懂就回傳空字串。
export function parseDay(text, year) {
  const m = String(text).trim().match(
    /^(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?\s*(?:[（(]?(?:週|星期|周)?[一二三四五六日][）)]?|\(?(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\)?)?$/i
  );
  if (!m) return '';
  const [y, mo, d] = [Number(m[1] || year), Number(m[2]), Number(m[3])];
  return y && isRealDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : '';
}

export function dayLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!m) return { label: iso, weekday: '' };
  return { label: `${m}/${d}`, weekday: '日一二三四五六'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] };
}

export function normalizeName(name) {
  return String(name || '').normalize('NFKC').toLowerCase().replace(/[\s'’`.,，、。・·()（）《》「」/-]/g, '');
}

function splitRow(line) {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim().replace(/^"|"$/g, ''));
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { cell += '"'; i += 1; } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '，')) { cells.push(cell); cell = ''; } else cell += c;
  }
  return [...cells, cell].map((c) => c.trim());
}

const HEADERS = {
  day: ['日期', 'date', 'day'],
  name: ['景點', '景點名稱', '名稱', '地點', 'name', 'place'],
  city: ['城市', '地區', 'city'],
  note: ['備註', '說明', 'note'],
};

// 每行一個景點，或「日期,景點,城市,備註」；單獨一行日期會套用到後面的景點。
export function parseImport(text, year) {
  const items = [];
  const seen = new Set();
  let columns = null;
  let currentDay = '';
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const cells = splitRow(raw.replace(/^ *[-*•‧] */, ''));
    if (!cells.some(Boolean)) continue;
    const keys = cells.map((c) => Object.keys(HEADERS).find((k) => HEADERS[k].includes(c.toLowerCase())));
    if (!columns && !items.length && keys.includes('name')) { columns = keys; continue; }
    let row = {};
    if (columns) {
      columns.forEach((key, i) => { if (key) row[key] = cells[i] || ''; });
      const day = parseDay(row.day || '', year);
      if (day) currentDay = day;
    } else {
      const day = parseDay(cells[0], year);
      if (day) currentDay = day;
      // 日期欄空白代表沿用上一個日期。
      if (day || (!cells[0] && cells.length > 1)) cells.shift();
      const [name = '', city = '', ...note] = cells;
      row = { name, city, note: note.filter(Boolean).join('，') };
    }
    const name = (row.name || '').slice(0, 80);
    const key = normalizeName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push({ name, city: row.city || '', note: row.note || '', day: currentDay });
  }
  return items;
}

// 使用者新增的景點，如果導覽庫已經有同名或指定回覆它的介紹，就直接連過去。
export function resolveItem(item, places) {
  const key = normalizeName(item.name);
  return places.find((p) => p.requestId === item.id
    || normalizeName(p.name) === key
    || String(p.localName || '').split(' / ').some((n) => normalizeName(n) === key)) || null;
}

// 把內建旅程和手機裡自己加的內容合起來。已正式製作的旅程以內建版本為準。
export function mergeTrips(published, local, places) {
  const own = local.trips.filter((t) => !published.some((p) => p.id === t.id));
  return [...published, ...own.map((t) => ({ ...t, own: true, days: [] }))].map((trip) => {
    const days = trip.days.map((d) => ({ ...d, items: [] }));
    const included = new Set(days.flatMap((d) => [...d.places, ...d.extra]));
    for (const item of local.items.filter((i) => i.tripId === trip.id)) {
      const place = resolveItem(item, places);
      if (place && included.has(place.id)) continue;
      let day = days.find((d) => d.date === item.day);
      if (!day) {
        day = item.day
          ? { date: item.day, ...dayLabel(item.day), title: '', places: [], extra: [], items: [] }
          : { date: '', label: '未排', weekday: '', title: '還沒排日期', places: [], extra: [], items: [] };
        days.push(day);
      }
      day.items.push({ ...item, placeId: place ? place.id : null });
    }
    // 內建的「第幾天」照順序排前面，自己加的日期接在後面，未排的放最後。
    const order = (d) => (d.date.startsWith('day-') ? `0${d.date.slice(4).padStart(3, '0')}` : d.date || '9999');
    days.sort((a, b) => order(a).localeCompare(order(b)));
    return { ...trip, days };
  });
}

export function pendingItems(trip) {
  return trip.days.flatMap((d) => d.items).filter((i) => !i.placeId);
}

// 交給 Claude 製作介紹的文字；旅程與景點編號讓完成後能自動對回來。
export function requestText(trip) {
  const lines = pendingItems(trip).map((i) => [
    `- ${i.name}`,
    i.city && `城市：${i.city}`,
    i.day && `日期：${i.day.replace(/^day-(\d+)$/, "第 $1 天")}`,
    i.lat !== undefined && `座標：${i.lat}, ${i.lng}`,
    i.note && `備註：${i.note}`,
    `編號：${i.id}`,
  ].filter(Boolean).join('｜'));
  return [
    '請幫「旅遊跟我走」（TravelWithMe 專案）製作以下景點介紹，並加進旅程。',
    `旅程：${trip.name}｜編號：${trip.id}${trip.start ? `｜${trip.start} 到 ${trip.end || trip.start}` : ''}`,
    ...lines,
  ].join('\n');
}

/* ---------- 語音 ---------- */

// 台灣中文語音，排序依序看：自然程度、男聲、線上版。
const NATURAL_VOICE = /natural|neural|enhanced|premium|siri|增強|優質|高品質/i;
// 瀏覽器不會提供性別，只能用已知的語音名稱判斷。
const MALE_VOICE = /yunjhe|zhiwei|雲哲|志威|cmn-tw-x-(ctd|cte)/i;
const FEMALE_VOICE = /hsiaochen|hsiaoyu|hanhan|yating|meijia|mei-jia|曉臻|曉雨|美佳|雅婷|cmn-tw-x-ctc|google 國語/i;
const voiceId = (v) => `${v.name} ${v.voiceURI}`;
const isNatural = (v) => NATURAL_VOICE.test(voiceId(v));
const voiceScore = (v) => (isNatural(v) ? 4 : 0) + (MALE_VOICE.test(voiceId(v)) ? 2 : 0) + (v.localService ? 0 : 1);

export function taiwanVoices(voices) {
  return voices.filter((v) => /^(zh|cmn)[-_](hant[-_])?tw/i.test(v.lang)).sort((a, b) => voiceScore(b) - voiceScore(a));
}

export function pickTaiwanVoice(voices, { chosen = '', localOnly = false } = {}) {
  const all = taiwanVoices(voices);
  const usable = localOnly && all.some((v) => v.localService) ? all.filter((v) => v.localService) : all;
  return usable.find((v) => v.voiceURI === chosen) || usable[0] || null;
}

// 「Microsoft HsiaoChen Online (Natural) - Chinese (Taiwan)」只留下好認的部分。
export function voiceLabel(voice) {
  const name = voice.name.replace(/^(Microsoft|Google)\s+/i, '').replace(/\s+(Online|-|\().*$/i, '').trim();
  const gender = MALE_VOICE.test(voiceId(voice)) ? '男聲，' : FEMALE_VOICE.test(voiceId(voice)) ? '女聲，' : '';
  const kind = `${gender}${isNatural(voice) ? '較自然' : '基本款'}`;
  return { name: name || voice.name, kind: voice.localService ? `${kind}，可離線` : `${kind}，需要網路` };
}

// 每段最多唸這麼多字：太短會一句一頓，太長則有些瀏覽器唸到一半會中斷。
const CHUNK_LENGTH = 70;

// 把相鄰的句子接成一段，唸起來才連貫；書名號與引號不唸出來。
export function speechChunks(text) {
  const clean = String(text).replace(/[「」『』《》〈〉]/g, '').replace(/[–—]/g, '到').replace(/\s+/g, ' ').trim();
  const sentences = (clean.match(/[^。！？!?；]+[。！？!?；]*/g) || []).map((s) => s.trim()).filter(Boolean);
  return sentences.reduce((chunks, sentence) => {
    const last = chunks[chunks.length - 1];
    if (last && last.length + sentence.length <= CHUNK_LENGTH) chunks[chunks.length - 1] = last + sentence;
    else chunks.push(sentence);
    return chunks;
  }, []);
}

export function placeSpeech(place) {
  return [
    `${place.name}。${place.headline}。`, ...place.why, place.tip,
    ...(place.highlights || []).map((h) => `${h.title}。${h.text}`),
  ];
}

export function workSpeech(work) {
  return [
    `${work.artist}，${work.title}。${work.hook}。`, ...work.story, `為什麼它是經典？${work.why}`,
    ...work.details.map((d) => `${d.title}。${d.text}`), `換你找找看。${work.ask}`,
  ];
}
