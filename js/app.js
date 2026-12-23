import {
  dayLabel, directionsUrl, distanceMeters, escapeHtml as esc, findArrival, formatDistance, mergeTrips,
  normalizeName, parseImport, parseRoute, pendingItems, photoUrl, placeImages, placeSpeech, requestText, searchUrl,
  sortByDistance, voiceLabel, workSpeech,
} from './core.js';
import { createAdmin, needsAdmin } from './admin.js';
import { createGate } from './gate.js';
import { createSpeaker } from './speech.js';
import { loadDays, loadLocal, loadVoice, newId, saveDays, saveLocal, saveVoice } from './store.js';
import { createViewer } from './viewer.js';

const IMAGE_CACHE = 'twm-images-v2';
const NEARBY_M = 300;
const view = document.querySelector('#view');
const viewer = createViewer(document.querySelector('#viewer'));
let voiceSettings = loadVoice();
const speaker = createSpeaker(showPlayer, window.speechSynthesis, voiceSettings);

const gate = createGate();
let passGate = null;
const admin = createAdmin();
let afterLogin = '';
let cities = [];
let places = [];
let credits = {};
let published = [];
let local = loadLocal();
let trips = [];

let position = null;
let watchId = null;
let gpsMessage = '';
let arrivedId = null;
let currentTripId = null;
let importPreview = null;
const chosenDays = new Map(loadDays());

const findPlace = (id) => places.find((p) => p.id === id);
const findTrip = (id) => trips.find((t) => t.id === id);
const findCity = (id) => cities.find((c) => c.id === id);
const tripPlaces = (trip) => trip.days
  .flatMap((d) => [...d.places, ...d.extra, ...d.items.map((i) => i.placeId)]).filter(Boolean).map(findPlace);
const paragraphs = (list) => list.map((t) => `<p>${esc(t)}</p>`).join('');
const link = (url, label, cls) =>
  `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;

function rebuild() {
  trips = mergeTrips(published, local, places);
}

function persist() {
  try {
    saveLocal(local);
  } catch {
    alert('手機的瀏覽器不讓我儲存資料，請確認不是無痕模式，或空間是否足夠。');
  }
  rebuild();
}

function credit(src) {
  const c = credits[src];
  if (!c) return '圖片：Wikimedia Commons（公有領域）';
  return `圖片：${c.author ? `${esc(c.author)}，` : ''}${link(c.url, c.licence, 'textlink')}，已縮放或裁切`;
}

// 特寫如果來自另一張照片，也要一起標示。
const creditSources = (work) => [work.image, ...work.details.map((d) => d.image).filter((src) => credits[src])]
  .map(credit).join('<br>');

function topbar(href, label) {
  return `<nav class="topbar"><a href="${href}">‹ ${esc(label)}</a></nav>`;
}


/* ---------- 語音朗讀 ---------- */

const listenButton = (placeId, workId = '') => `<button class="button listen" data-action="listen"
  data-place="${placeId}" data-work="${workId}">朗讀這段介紹</button>
  <button class="button quiet listen" data-action="voice-open">換聲音</button>`;

function showPlayer({ status, title, message }) {
  const bar = document.querySelector('#player');
  bar.hidden = status === 'idle' && !message;
  const paused = status === 'paused';
  bar.innerHTML = status === 'idle'
    ? `<p>${esc(message)}</p><button data-action="speech-stop">知道了</button>`
    : `<p>${paused ? '已暫停' : '正在朗讀'}：${esc(title)}</p>
      <button data-action="${paused ? 'speech-resume' : 'speech-pause'}">${paused ? '繼續' : '暫停'}</button>
      <button data-action="speech-stop">停止</button>`;
}

const VOICE_SAMPLE = '走到大衛像前面，先別急著拍照。你看他的右手，是不是大得有點奇怪？';
const RATES = [[1, '慢一點'], [1.25, '正常'], [1.5, '快一點'], [1.75, '更快']];

async function showVoices() {
  const dialog = document.querySelector('#voices');
  const voices = await speaker.voices();
  const chosen = voices.find((v) => v.voiceURI === voiceSettings.voice) || voices[0];
  const option = (group, value, checked, name, kind = '') => `<label class="choice">
    <input type="radio" name="${group}" value="${esc(value)}"${checked ? ' checked' : ''}><span>${esc(name)}${kind ? `<small>${esc(kind)}</small>` : ''}</span></label>`;
  dialog.innerHTML = `<h2>選一個聽得舒服的聲音</h2>
    ${voices.length ? `<p class="small">點一下就會試聽，選好會記住。</p>
    <fieldset><legend>聲音</legend>${voices.map((v) => { const l = voiceLabel(v); return option('voice', v.voiceURI, v === chosen, l.name, l.kind); }).join('')}</fieldset>
    <fieldset class="rates"><legend>速度</legend>${RATES.map(([r, name]) => option('rate', r, r === voiceSettings.rate, name)).join('')}</fieldset>`
    : '<p>這個瀏覽器沒有台灣中文語音。</p>'}
    <h3>想要男聲或更自然的聲音</h3>
    <p class="small">電腦：用 Edge 開啟，可以選自然的台灣男聲 YunJhe。</p>
    <p class="small">iPhone：在「設定」搜尋「語音」，到朗讀內容的聲音選單，下載中文（台灣）的增強版。iPhone 目前只開放台灣女聲給網頁使用。</p>
    <p class="small">Android：在「設定」搜尋「文字轉語音」，下載中文（台灣）的語音資料。有沒有男聲要看手機。</p>
    <button class="button wide" data-action="voice-close">完成</button>`;
  if (!dialog.open) dialog.showModal();
}

document.querySelector('#voices').addEventListener('change', (e) => {
  const { name, value } = e.target;
  voiceSettings = { ...voiceSettings, [name]: name === 'rate' ? Number(value) : value };
  saveVoice(voiceSettings);
  speaker.configure(voiceSettings);
  speaker.start('試聽', [VOICE_SAMPLE]);
});
document.querySelector('#voices').addEventListener('close', () => speaker.stop());

/* ---------- 首頁：旅程清單 ---------- */

function gpsPanel() {
  const arrived = findPlace(arrivedId);
  if (arrived) {
    const near = sortByDistance(position, places)
      .filter(({ place, distance }) => place.id !== arrivedId && distance <= NEARBY_M).slice(0, 3);
    const links = near.map(({ place }) => `<a class="textlink" href="#/p/${place.id}">${esc(place.name)}</a>`);
    return `<div class="gps here"><p><strong>你在${esc(arrived.name)}</strong></p>
      <a class="button" href="#/p/${arrived.id}">開始導覽</a>
      ${links.length ? `<p class="near">也在旁邊：${links.join('、')}</p>` : ''}</div>`;
  }
  if (watchId !== null) {
    const text = position ? '附近還沒有收錄的景點，靠近時會自動打開介紹。' : '正在找你的位置…';
    return `<div class="gps"><p>${text}</p><button class="button quiet" data-action="gps-stop">停止定位</button></div>`;
  }
  return `<div class="gps"><p>${esc(gpsMessage || '打開定位，走到景點就會自動出現介紹。')}</p>
    <button class="button" data-action="gps-start">開始定位</button></div>`;
}

function tripDates(trip) {
  if (!trip.start) return trip.days.length ? `${trip.days.length} 天` : '日期未定';
  const short = (iso) => iso.replaceAll('-', '/');
  return trip.end && trip.end !== trip.start ? `${short(trip.start)} – ${short(trip.end)}` : short(trip.start);
}

function coverCard({ href, place, title, sub, kind = '' }) {
  const image = place && place.image;
  return `<a class="cover ${kind}${image ? '' : ' plain'}" href="${href}">
    ${image ? `<img src="${esc(image)}" alt="" loading="lazy" style="object-position:${esc(place.coverPosition || '50% 50%')}">` : ''}
    <span class="cover-text"><strong>${esc(title)}</strong><span>${sub}</span></span></a>`;
}

function homeView() {
  return `<header class="masthead"><h1>旅遊跟我走</h1><p>走到哪，故事就說到哪</p></header>
    <section id="gps" aria-live="polite">${gpsPanel()}</section>
    <h2 class="section-title">我的旅程</h2>
    ${trips.map((trip) => {
    const list = tripPlaces(trip);
    const pending = pendingItems(trip).length;
    return coverCard({
      href: `#/t/${trip.id}`,
      place: findPlace(trip.cover) || list.find((p) => p.image),
      title: trip.name,
      sub: `${tripDates(trip)}<br>${list.length + pending} 個景點${pending ? `，${pending} 個待製作介紹` : ''}`,
      kind: 'trip',
    });
  }).join('')}
    ${admin.active ? '<p class="prose section-gap"><a class="button quiet wide" href="#/new">新增旅程</a></p>' : ''}
    <p class="prose admin-entry">${admin.active
    ? '管理者已登入。<button class="textlink" data-action="sign-out">登出</button>'
    : '<a class="textlink" href="#/login">管理者登入</a>'}</p>`;
}

/* ---------- 旅程 ---------- */

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function currentDay(trip) {
  return trip.days.find((d) => d.date === chosenDays.get(trip.id))
    || trip.days.find((d) => d.date === today()) || trip.days[0];
}

function placeCard(place) {
  const distance = position ? `，距離你 ${formatDistance(distanceMeters(position, place))}` : '';
  const text = place.works.length ? `${place.works.length} 件必看作品` : esc(place.headline);
  return coverCard({ href: `#/p/${place.id}`, place, title: place.name, sub: text + distance });
}

function itemCard(item) {
  if (item.placeId) return placeCard(findPlace(item.placeId));
  return `<div class="pending"><h3>${esc(item.name)}</h3>
    <p class="label">${[item.city, item.note].filter(Boolean).map(esc).join('，') || '你新增的景點'}</p>
    <p class="state">待製作介紹</p>
    <p class="actions">${link(directionsUrl(`${item.name} ${item.city || ''}`.trim()), '導航', 'button')}
      ${admin.active ? `<button class="button quiet" data-action="delete-item" data-id="${esc(item.id)}">刪除</button>` : ''}</p></div>`;
}

function dayView(trip, day) {
  const placeIds = [...day.places, ...day.extra, ...day.items.map((i) => i.placeId).filter(Boolean)];
  const dayCities = cities.filter((c) => placeIds.some((id) => findPlace(id).cityId === c.id));
  return `<nav class="days" aria-label="選擇日期">${trip.days.map((d) => `
      <button data-action="day" data-date="${esc(d.date)}"${d === day ? ' aria-current="true"' : ''}>
        <strong>${esc(d.label)}</strong>${d.weekday ? `<span>週${esc(d.weekday)}</span>` : ''}</button>`).join('')}</nav>
    <h2 class="section-title">${esc(day.title || `${day.label} 的景點`)}</h2>
    ${day.note ? `<p class="note day-note">${esc(day.note)}</p>` : ''}
    ${day.places.map((id) => placeCard(findPlace(id))).join('')}
    ${day.items.map(itemCard).join('')}
    ${day.extra.length ? `<h2 class="section-title">備選與順路</h2>
      ${day.extra.map((id) => placeCard(findPlace(id))).join('')}` : ''}
    ${dayCities.map((c) => `<a class="next" href="#/c/${c.id}">
      <span>肚子餓了嗎</span><strong>${esc(c.name)}吃什麼</strong></a>`).join('')}`;
}

function manageView(trip, pending) {
  return `<section class="prose"><h2>管理這趟旅程</h2>
      ${pending ? `<div class="note"><p><strong>${pending} 個景點等著製作介紹。</strong>複製清單後貼給 Claude，請它查資料、寫故事、配圖。</p>
        <button class="button" data-action="copy-request" data-trip="${esc(trip.id)}">複製製作清單</button>
        <textarea id="request" readonly hidden rows="8" aria-label="製作清單"></textarea>
        <p class="small" id="copy-status" role="status"></p></div>` : ''}
      <p class="actions section-gap"><a class="button quiet" href="#/t/${esc(trip.id)}/add">新增景點</a>
        <a class="button quiet" href="#/t/${esc(trip.id)}/import">匯入景點</a>
        ${trip.own ? `<button class="button quiet" data-action="delete-trip" data-trip="${esc(trip.id)}">刪除旅程</button>` : ''}</p>
      <p class="small">自己新增的內容只存在這支手機裡，清除瀏覽器資料就會消失。</p></section>`;
}

function tripView(trip) {
  const day = currentDay(trip);
  const pending = pendingItems(trip).length;
  const first = day && findPlace(day.places[0]);
  return `${topbar('#/', '所有旅程')}
    <header class="plain-head"><h1>${esc(trip.name)}</h1><p class="label">${tripDates(trip)}</p></header>
    <section id="gps" aria-live="polite">${gpsPanel()}</section>
    ${day ? dayView(trip, day) : '<p class="prose section-gap">還沒有景點。</p>'}
    ${admin.active ? manageView(trip, pending) : ''}
    ${first ? `<section class="prose"><h2>離線使用</h2><p>現場訊號可能不穩，可以先用 Wi-Fi 把圖片存進手機。</p>
      <button class="button quiet" data-action="download-day" data-trip="${esc(trip.id)}">下載這天的圖片</button>
      <p class="small" id="download-status" role="status"></p></section>` : ''}
    ${first ? `<p class="sample">人不在現場，也能看看抵達時的效果。
      <button class="textlink" data-action="simulate" data-place="${first.id}">模擬走到${esc(first.name)}</button></p>` : ''}`;
}

const field = (name, label, attrs = '') =>
  `<label class="field"><span>${label}</span><input name="${name}" ${attrs}></label>`;

function loginView() {
  return `${topbar('#/', '所有旅程')}
    <header class="plain-head"><h1>管理者登入</h1><p class="label">登入後可以新增旅程、新增與匯入景點。</p></header>
    <form class="prose" data-form="login">
      ${field('user', '帳號', 'required autocomplete="username" autocapitalize="none" spellcheck="false"')}
      ${field('password', '密碼', 'type="password" required autocomplete="current-password"')}
      <p class="error" role="alert"></p>
      <button class="button wide">登入</button></form>`;
}

function gateView() {
  return `<header class="masthead"><h1>旅遊跟我走</h1><p>請輸入密碼，就可以開始看。</p></header>
    <form class="prose" data-form="gate">
      ${field('password', '密碼', 'type="password" inputmode="numeric" required autocomplete="current-password"')}
      <p class="error" role="alert"></p>
      <button class="button wide">進入</button></form>`;
}

function newTripView() {
  return `${topbar('#/', '所有旅程')}
    <header class="plain-head"><h1>新增旅程</h1></header>
    <form class="prose" data-form="trip">
      ${field('name', '旅程名稱', 'required maxlength="40" placeholder="例如：2028 京都"')}
      ${field('start', '出發日', 'type="date"')}${field('end', '回程日', 'type="date"')}
      <p class="error" role="alert"></p>
      <button class="button wide">建立旅程</button></form>`;
}

// 內建旅程只有「第幾天」，自己建立的旅程才用日期。
function dayField(trip) {
  if (trip.own) {
    const range = `${trip.start ? ` min="${trip.start}"` : ''}${trip.end ? ` max="${trip.end}"` : ''}`;
    return field('day', '日期', `type="date"${range}`);
  }
  return `<label class="field"><span>哪一天</span><select name="day"><option value="">還沒決定</option>
    ${trip.days.filter((d) => d.date).map((d) => `<option value="${esc(d.date)}">${esc(d.label)}，${esc(d.title || '')}</option>`).join('')}</select></label>`;
}

function addView(trip) {
  return `${topbar(`#/t/${trip.id}`, trip.name)}
    <header class="plain-head"><h1>新增景點</h1></header>
    <form class="prose" data-form="item" data-trip="${esc(trip.id)}">
      ${field('name', '景點名稱', 'required maxlength="80" placeholder="中文或當地名稱都可以"')}
      ${field('city', '城市', 'maxlength="40"')}
      ${dayField(trip)}
      ${field('note', '想知道什麼', 'maxlength="200" placeholder="例如：有小孩同行，想聽故事"')}
      <p class="error" role="alert"></p>
      <button class="button wide">加入旅程</button></form>`;
}

function importView(trip) {
  const items = importPreview && importPreview.tripId === trip.id ? importPreview.items : null;
  const head = `${topbar(`#/t/${trip.id}`, trip.name)}<header class="plain-head"><h1>匯入景點</h1></header>`;
  if (items) {
    const detail = (i) => [i.day && dayLabel(i.day).label, i.city, i.note].filter(Boolean).map(esc).join('，') || '未排日期';
    return `${head}<section class="prose"><p><strong>找到 ${items.length} 個新景點，確認後才會加入。</strong></p>
      <ol class="preview">${items.map((i) => `<li><strong>${esc(i.name)}</strong><span class="label">${detail(i)}</span></li>`).join('')}</ol>
      <p class="actions"><button class="button" data-action="import-confirm" data-trip="${esc(trip.id)}">全部加入</button>
      <button class="button quiet" data-action="import-cancel">重新貼上</button></p></section>`;
  }
  return `${head}<form class="prose" data-form="import" data-trip="${esc(trip.id)}">
      <p>一行一個景點。從 Excel 複製表格貼上也可以，欄位順序是「日期、景點、城市、備註」。</p>
      <label class="field"><span>貼上景點</span>
        <textarea name="text" rows="9" placeholder="2/6&#10;圓形競技場，維羅納&#10;朱麗葉故居，維羅納"></textarea></label>
      <label class="field"><span>或選擇 CSV、文字檔</span>
        <input name="file" type="file" accept=".csv,.txt,text/csv,text/plain"></label>
      <p class="error" role="alert"></p>
      <button class="button wide">看看找到哪些景點</button>
      <p class="small section-gap">行程表格式比較複雜時，直接把 Excel 檔交給 Claude 整理會更準。</p></form>`;
}

/* ---------- 景點 ---------- */

// 返回剛才看的旅程；直接打開網址時，找第一個包含這個景點的旅程。
function tripBar(place) {
  const trip = findTrip(currentTripId) || trips.find((t) => tripPlaces(t).includes(place));
  return trip ? topbar(`#/t/${trip.id}`, trip.name) : topbar('#/', '所有旅程');
}

function tabs(place, active) {
  const tab = (id, href, label) =>
    `<a href="${href}"${id === active ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="tabs" aria-label="${esc(place.name)}">
    ${tab('place', `#/p/${place.id}`, '看什麼')}${tab('food', `#/p/${place.id}/food`, '附近美食')}</nav>`;
}

function highlightView(h) {
  const image = h.image ? `<button class="zoomable" data-action="zoom" data-src="${esc(h.image)}" data-text="${esc(h.title)}" aria-label="放大${esc(h.title)}">
      <img src="${esc(h.image)}" alt="${esc(h.title)}" loading="lazy"></button>` : '';
  const look = h.photo ? `<p>${link(photoUrl(h.photo), '看實景照片', 'button quiet')}</p>` : '';
  return `<article>${image}<div class="prose"><h3>${esc(h.title)}</h3><p>${esc(h.text)}</p>${look}
    ${h.image ? `<p class="small">${credit(h.image)}</p>` : ''}</div></article>`;
}

// 說明提到的東西直接配圖，放在第一段後面。
function whyView({ why, figure }) {
  if (!figure) return paragraphs(why);
  return `${paragraphs(why.slice(0, 1))}
      <figure class="inline"><button class="zoomable" data-action="zoom" data-src="${esc(figure.image)}" data-text="${esc(figure.caption)}" aria-label="放大${esc(figure.caption)}">
        <img src="${esc(figure.image)}" alt="${esc(figure.caption)}"></button>
        <figcaption>${esc(figure.caption)}<br><span class="small">${credit(figure.image)}</span></figcaption></figure>
      ${paragraphs(why.slice(1))}`;
}

function placeView(place) {
  const { highlights = [], info = [], links = [], works } = place;
  return `${tripBar(place)}
    <header class="${place.image ? 'hero' : 'plain-head'}">
      ${place.image ? `<img src="${esc(place.image)}" alt="" style="object-position:${esc(place.coverPosition || '50% 50%')}">` : ''}
      <div><h1>${esc(place.name)}</h1><p lang="it">${esc(place.localName)}</p></div></header>
    ${tabs(place, 'place')}
    <section class="prose">${listenButton(place.id)}<h2>${esc(place.headline)}</h2>${whyView(place)}
      <p class="note">${esc(place.tip)}</p></section>
    ${works.length ? `<h2 class="section-title">必看作品</h2><ol class="works">${works.map((w) => `
      <li><a href="#/p/${place.id}/w/${w.id}">
        <img src="${esc(w.image)}" width="${w.width}" height="${w.height}" alt="${esc(w.title)}" loading="lazy">
        <h3>${esc(w.hook)}</h3><p>${esc(w.artist)}《${esc(w.title)}》<br>${esc(w.room)}</p></a></li>`).join('')}</ol>` : ''}
    ${highlights.length ? `<section class="highlights"><h2 class="section-title">${works.length ? '還有這些' : '到了要看這些'}</h2>
      ${highlights.map(highlightView).join('')}</section>` : ''}
    <section class="prose"><h2>參觀資訊</h2>
      ${info.length ? `<dl>${info.map((i) => `<dt>${esc(i.label)}</dt><dd>${esc(i.text)}</dd>`).join('')}</dl>` : ''}
      <p class="actions">${link(directionsUrl(place.mapQuery), '導航到這裡', 'button')}
        ${link(searchUrl(place.mapQuery), '看評論與營業時間', 'button quiet')}
        ${links.map((l) => link(l.url, l.label, 'button quiet')).join('')}</p>
      <p class="small">資料查核日期：${esc(place.checked)}。時間與票價可能變動，出發前請再確認。</p>
      ${place.image ? `<p class="small">${credit(place.image)}</p>` : ''}</section>
    ${placeImages(place).length ? `<section class="prose"><h2>離線使用</h2>
      <p>現場訊號可能不穩，可以先用 Wi-Fi 把圖片存進手機。</p>
      <button class="button quiet" data-action="download" data-place="${place.id}">下載這個景點</button>
      <p class="small" id="download-status" role="status"></p></section>` : ''}`;
}

function workView(place, work) {
  const next = place.works[place.works.indexOf(work) + 1];
  const name = `${work.artist}《${work.title}》`;
  return `${topbar(`#/p/${place.id}`, place.name)}
    <figure class="painting">
      <button data-action="zoom" data-src="${esc(work.image)}" data-text="${esc(name)}" aria-label="放大${esc(name)}">
        <img src="${esc(work.image)}" width="${work.width}" height="${work.height}" alt="${esc(name)}"></button>
      ${work.details.map((d, i) => `<button class="spot" style="left:${d.x}%;top:${d.y}%" data-action="detail" data-target="d-${d.id}" aria-label="看細節：${esc(d.title)}">${i + 1}</button>`).join('')}
    </figure>
    <p class="hint">點圖可放大${work.details.length ? '，點數字看細節' : ''}</p>
    <article class="prose">
      <h1>${esc(work.hook)}</h1>
      <p class="label">${esc(name)}<br>${esc(work.year)}，${esc(work.room)}</p>
      ${listenButton(place.id, work.id)}
      ${paragraphs(work.story)}
      <h2>為什麼它是經典</h2><p>${esc(work.why)}</p>
      ${work.details.length ? '<h2>靠近一點看</h2>' : ''}
    </article>
    ${work.details.map((d, i) => `<section class="detail" id="d-${d.id}" tabindex="-1">
      <button data-action="zoom" data-src="${esc(d.image)}" data-text="${esc(d.title)}" aria-label="放大細節：${esc(d.title)}">
        <img src="${esc(d.image)}" alt="${esc(d.title)}" loading="lazy"></button>
      <div class="prose"><h3><span class="num">${i + 1}</span>${esc(d.title)}</h3><p>${esc(d.text)}</p></div></section>`).join('')}
    <section class="prose"><h2>換你找找看</h2><p>${esc(work.ask)}</p>
      <p class="small">${work.source ? `${link(work.source, '作品資料來源', 'textlink')}，` : ''}${creditSources(work)}</p></section>
    <a class="next" href="${next ? `#/p/${place.id}/w/${next.id}` : `#/p/${place.id}/food`}">
      <span>${next ? '下一件' : '看完了，去吃點東西'}</span>
      <strong>${next ? `${esc(next.artist)}《${esc(next.title)}》` : '附近美食'}</strong></a>`;
}

function foodView(city, place) {
  return `${place ? tripBar(place) : topbar(findTrip(currentTripId) ? `#/t/${currentTripId}` : '#/', '回到行程')}
    <header class="plain-head"><h1>${esc(city.name)}吃什麼</h1></header>
    ${place ? tabs(place, 'food') : ''}
    ${city.dishes.map((dish) => `<section class="dish prose">
      <h2>${esc(dish.name)}</h2><p class="label" lang="it">${esc(dish.localName)}</p><p>${esc(dish.text)}</p>
      ${dish.shops.map((s) => `<div class="shop"><h3>${esc(s.name)}</h3>
        <p class="label">${esc(s.address)}</p><p>${esc(s.note)}</p>
        <p class="actions">${link(directionsUrl(s.mapQuery), '導航', 'button')}
        ${link(searchUrl(s.mapQuery), '看評論與營業時間', 'button quiet')}</p></div>`).join('')}
    </section>`).join('')}
    <p class="small prose">最新評分與營業時間以 Google 地圖為準。</p>`;
}

function render() {
  if (!gate.open) return;
  const route = parseRoute(location.hash);
  const place = findPlace(route.placeId);
  const trip = findTrip(route.tripId);
  const city = findCity(route.cityId);
  const work = place && place.works.find((w) => w.id === route.workId);
  if (trip) currentTripId = trip.id;
  let title = '旅遊跟我走';
  const show = (html, name) => {
    view.innerHTML = html;
    if (name) title = `${name}｜${title}`;
  };
  const locked = needsAdmin(route.view) && !admin.active;
  if (locked) afterLogin = location.hash;
  if (locked || route.view === 'login') show(loginView(), '管理者登入');
  else if (route.view === 'new') show(newTripView(), '新增旅程');
  else if (trip && route.view === 'add') show(addView(trip), '新增景點');
  else if (trip && route.view === 'import') show(importView(trip), '匯入景點');
  else if (trip) show(tripView(trip), trip.name);
  else if (city) show(foodView(city), `${city.name}吃什麼`);
  else if (work) show(workView(place, work), work.title);
  else if (place && route.view === 'food') show(foodView(findCity(place.cityId), place), '附近美食');
  else if (place) show(placeView(place), place.name);
  else show(homeView());
  document.title = title;
  const chip = view.querySelector('.days [aria-current]');
  if (chip) chip.parentElement.scrollLeft = chip.offsetLeft - 20;
}

/* ---------- 定位 ---------- */

function refreshGps() {
  const panel = document.querySelector('#gps');
  if (panel) panel.innerHTML = gpsPanel();
}

function onPosition(next) {
  position = next;
  const arrived = findArrival(position, places);
  const isNewArrival = arrived && arrived.id !== arrivedId;
  arrivedId = arrived ? arrived.id : null;
  // 只在首頁和旅程頁自動跳轉，正在看介紹或填資料時不打斷。
  if (isNewArrival && ['home', 'trip'].includes(parseRoute(location.hash).view)) location.hash = `#/p/${arrived.id}`;
  else refreshGps();
}

function stopGps(message = '') {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  arrivedId = null;
  gpsMessage = message;
  refreshGps();
}

function startGps() {
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    gpsMessage = '這個瀏覽器目前不能定位，請直接從下面選景點。';
    refreshGps();
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    ({ coords }) => onPosition({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
    (error) => {
      // 逾時或暫時收不到訊號時繼續等，只有被拒絕才停止。
      if (error.code === error.PERMISSION_DENIED) {
        stopGps('沒有定位權限。請到瀏覽器設定允許定位，或直接從下面選景點。');
      }
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 }
  );
  refreshGps();
}

/* ---------- 離線下載 ---------- */

async function downloadImages(images, button) {
  const status = document.querySelector('#download-status');
  if (!('caches' in window)) {
    status.textContent = '這個瀏覽器不支援離線下載。';
    return;
  }
  button.disabled = true;
  let done = 0;
  try {
    const cache = await caches.open(IMAGE_CACHE);
    for (const src of images) {
      if (!(await cache.match(src))) await cache.add(src);
      done += 1;
      status.textContent = `已下載 ${done}／${images.length} 張`;
    }
    status.textContent = '下載完成，沒有網路也能看。';
  } catch {
    status.textContent = `下載到第 ${done} 張時中斷，請確認網路後再按一次。`;
  }
  button.disabled = false;
}

/* ---------- 新增、匯入、刪除 ---------- */

function newItems(trip, items) {
  const known = new Set([
    ...tripPlaces(trip).flatMap((p) => [p.name, ...p.localName.split(' / ')]),
    ...local.items.filter((i) => i.tripId === trip.id).map((i) => i.name),
  ].map(normalizeName));
  return items.filter((i) => !known.has(normalizeName(i.name)));
}

function addItems(trip, items) {
  local.items.push(...items.map((i) => ({ ...i, id: newId('i'), tripId: trip.id })));
  persist();
  chosenDays.set(trip.id, items[0].day);
  location.hash = `#/t/${trip.id}`;
}

function submitTrip(data) {
  const name = data.name.trim();
  if (!name) return '請先幫旅程取個名字。';
  if (data.end && !data.start) return '請先填出發日。';
  if (data.end && data.end < data.start) return '回程日不能早於出發日。';
  const trip = { id: newId('t'), name, start: data.start, end: data.end };
  local.trips.push(trip);
  persist();
  location.hash = `#/t/${trip.id}`;
  return '';
}

function submitItem(data, trip) {
  const item = { name: data.name.trim(), city: data.city.trim(), day: data.day, note: data.note.trim() };
  if (!item.name) return '請填景點名稱。';
  if (!newItems(trip, [item]).length) return '這個景點已經在旅程裡了。';
  addItems(trip, [item]);
  return '';
}

async function submitImport(data, trip) {
  const text = data.file && data.file.size ? await data.file.text() : data.text;
  const found = parseImport(text, Number((trip.start || today()).slice(0, 4)));
  if (!found.length) return '沒有找到景點，請確認每行寫一個景點名稱。';
  const items = newItems(trip, found);
  if (!items.length) return '這些景點都已經在旅程裡了。';
  importPreview = { tripId: trip.id, items };
  render();
  window.scrollTo(0, 0);
  return '';
}

function submitLogin(data) {
  if (!admin.signIn(data.user, data.password)) return '帳號或密碼不對，請再試一次。';
  const target = afterLogin || '#/';
  afterLogin = '';
  if (location.hash === target) render();
  else location.hash = target;
  return '';
}

async function submitGate(data) {
  if (!(await gate.enter(data.password))) return '密碼不對，請再試一次。';
  view.innerHTML = '<p class="prose">載入中…</p>';
  passGate();
  return '';
}

// 輸入正確密碼後才會載入景點資料。
function askPassword() {
  view.innerHTML = gateView();
  return new Promise((resolve) => { passGate = resolve; });
}

const forms = { gate: submitGate, login: submitLogin, trip: submitTrip, item: submitItem, import: submitImport };
const ADMIN_ACTIONS = ['copy-request', 'import-confirm', 'delete-item', 'delete-trip'];

async function copyRequest(trip) {
  const box = document.querySelector('#request');
  const status = document.querySelector('#copy-status');
  box.value = requestText(trip);
  try {
    await navigator.clipboard.writeText(box.value);
    status.textContent = '已複製，可以貼給 Claude 了。';
  } catch {
    box.hidden = false;
    box.select();
    status.textContent = '這個瀏覽器不能自動複製，請長按上面的文字複製。';
  }
}

/* ---------- 事件 ---------- */

const actions = {
  'gps-start': startGps,
  'gps-stop': () => stopGps(),
  simulate({ place }) {
    const { lat, lng } = findPlace(place);
    arrivedId = null;
    onPosition({ lat, lng, accuracy: 10 });
  },
  day({ date }) {
    chosenDays.set(currentTripId, date);
    saveDays(chosenDays);
    render();
    view.querySelector('.days').scrollIntoView();
  },
  zoom: ({ src, text }) => viewer.open(src, text),
  listen({ place, work }) {
    const item = findPlace(place);
    const piece = item.works.find((w) => w.id === work);
    speaker.start(piece ? piece.title : item.name, piece ? workSpeech(piece) : placeSpeech(item));
  },
  'sign-out'() {
    admin.signOut();
    render();
  },
  'voice-open': () => { speaker.stop(); showVoices(); },
  'voice-close': () => document.querySelector('#voices').close(),
  'speech-pause': () => speaker.pause(),
  'speech-resume': () => speaker.resume(),
  'speech-stop': () => speaker.stop(),
  detail({ target }) {
    const section = document.getElementById(target);
    section.focus({ preventScroll: true });
    section.scrollIntoView();
  },
  download: ({ place }, button) => downloadImages(placeImages(findPlace(place)), button),
  'download-day'({ trip }, button) {
    const day = currentDay(findTrip(trip));
    const images = [...day.places, ...day.extra].map(findPlace).flatMap(placeImages);
    downloadImages([...new Set(images)], button);
  },
  'copy-request': ({ trip }) => copyRequest(findTrip(trip)),
  'import-confirm'({ trip }) {
    const { items } = importPreview;
    importPreview = null;
    addItems(findTrip(trip), items);
  },
  'import-cancel'() {
    importPreview = null;
    render();
  },
  'delete-item'({ id }) {
    const item = local.items.find((i) => i.id === id);
    if (!confirm(`要從旅程移除「${item.name}」嗎？`)) return;
    local.items = local.items.filter((i) => i.id !== id);
    persist();
    render();
  },
  'delete-trip'({ trip }) {
    if (!confirm(`要刪除「${findTrip(trip).name}」和裡面自己新增的景點嗎？刪除後無法復原。`)) return;
    local = { trips: local.trips.filter((t) => t.id !== trip), items: local.items.filter((i) => i.tripId !== trip) };
    persist();
    location.hash = '#/';
  },
};

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button || (ADMIN_ACTIONS.includes(button.dataset.action) && !admin.active)) return;
  actions[button.dataset.action](button.dataset, button);
});

view.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  if (!['gate', 'login'].includes(form.dataset.form) && !admin.active) return;
  const data = Object.fromEntries(new FormData(form));
  form.querySelector('.error').textContent = await forms[form.dataset.form](data, findTrip(form.dataset.trip));
});

// 記住每一頁捲到哪裡，返回時回到原位；前往新頁面則從頂端開始。
const scrollPositions = new Map();
let currentHash = location.hash;
history.scrollRestoration = 'manual';
window.addEventListener('scroll', () => scrollPositions.set(currentHash, window.scrollY), { passive: true });
document.addEventListener('click', (e) => {
  const anchor = e.target.closest('a[href^="#"]');
  if (anchor && !anchor.closest('.topbar')) scrollPositions.delete(anchor.getAttribute('href'));
});
window.addEventListener('hashchange', () => {
  currentHash = location.hash;
  speaker.stop();
  importPreview = null;
  const top = scrollPositions.get(currentHash) || 0;
  render();
  window.scrollTo(0, top);
});

/* ---------- 載入資料 ---------- */

async function loadJson(path) {
  const response = await fetch(`data/${path}.json`);
  if (!response.ok) throw new Error(path);
  return response.json();
}

if (!gate.open) await askPassword();

try {
  const index = await loadJson('index');
  const loadAll = (folder) => Promise.all(index[folder].map((id) => loadJson(`${folder}/${id}`)));
  const [tripList, guideList, workList, creditMap] = await Promise.all([
    loadAll('trips'), loadAll('guides'), loadAll('works'), loadJson('credits'),
  ]);
  const works = new Map(index.works.map((id, i) => [id, workList[i].works]));
  published = tripList;
  cities = guideList;
  credits = creditMap;
  places = guideList.flatMap((city) => city.places.map((place) => ({
    checked: city.checked, ...place, cityId: city.id, works: works.get(place.id) || [],
  })));
  rebuild();
  render();
} catch (error) {
  console.error(error);
  view.innerHTML = '<p class="prose">景點資料載入失敗，請確認網路後重新整理。</p>';
}

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js');
