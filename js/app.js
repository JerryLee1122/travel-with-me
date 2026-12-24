import {
  directionsUrl, escapeHtml as esc, formatDistance, parseRoute, pendingItems, photoUrl, placeImages, placeSpeech,
  searchUrl, voiceLabel, workSpeech,
} from './core.js';
import { createAuth, ExpiredError, needsAdmin } from './auth.js';
import { createBackoffice } from './backoffice.js';
import { createSpeaker } from './speech.js';
import { loadDays, loadVoice, saveDays, saveVoice } from './store.js';
import { createStore } from './trip-store.js';
import { arrangeTrip, rankPlaces } from './trips.js';
import { field, link, topbar } from './ui.js';
import { createViewer } from './viewer.js';

const IMAGE_CACHE = 'twm-images-v2';
const view = document.querySelector('#view');
const viewer = createViewer(document.querySelector('#viewer'));
let voiceSettings = loadVoice();
const speaker = createSpeaker(showPlayer, window.speechSynthesis, voiceSettings);

const auth = createAuth();
const store = createStore(auth);
let passGate = null;
let afterLogin = '';
let cities = [];
let places = [];
let credits = {};
let backoffice = null;
const data = { trips: [], activeId: '' };

let position = null;
let watchId = null;
let gpsMessage = '';
let cardMode = 'near'; // 開啟定位後的排法：near 依距離，days 依行程
let currentTripId = '';
const chosenDays = new Map(loadDays());

const findPlace = (id) => places.find((p) => p.id === id);
const findTrip = (id) => {
  const trip = data.trips.find((t) => t.id === id);
  return trip && arrangeTrip(trip, places);
};
const findCity = (id) => cities.find((c) => c.id === id);
const tripPlaces = (trip) => [...new Set(trip.days.flatMap((d) => d.items).map((i) => findPlace(i.placeId)).filter(Boolean))];
const paragraphs = (list) => list.map((t) => `<p>${esc(t)}</p>`).join('');
function credit(src) {
  const c = credits[src];
  if (!c) return '圖片：Wikimedia Commons（公有領域）';
  return `圖片：${c.author ? `${esc(c.author)}，` : ''}${link(c.url, c.licence, 'textlink')}，已縮放或裁切`;
}

// 特寫如果來自另一張照片，也要一起標示。
const creditSources = (work) => [work.image, ...work.details.map((d) => d.image).filter((src) => credits[src])]
  .map(credit).join('<br>');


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

/* ---------- 首頁：顯示中的行程與景點卡片 ---------- */

function gpsPanel() {
  if (position || watchId !== null) {
    const text = position ? '景點依距離排列，走動時會自動更新。' : '正在找你的位置…';
    return `<div class="gps"><p>${text}</p><button class="button quiet" data-action="gps-stop">停止定位</button></div>`;
  }
  return `<div class="gps"><p>${esc(gpsMessage || '打開定位，最近的景點卡片會自動排到最上面。')}</p>
    <button class="button" data-action="gps-start">開始定位</button></div>`;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function currentDay(trip) {
  return trip.days.find((d) => d.date === chosenDays.get(trip.id))
    || trip.days.find((d) => d.date === today()) || trip.days[0];
}

const summary = (place) => (place.works.length ? `${place.works.length} 件必看作品` : esc(place.headline));

function bigCard(place, note, badge = '') {
  const { image } = place;
  return `<a class="cover${image ? '' : ' plain'}${badge ? ' nearest' : ''}" href="#/p/${place.id}">
    ${image ? `<img src="${esc(image)}" alt="" loading="lazy" style="object-position:${esc(place.coverPosition || '50% 50%')}">` : ''}
    <span class="cover-text">${badge ? `<em>${badge}</em>` : ''}<strong>${esc(place.name)}</strong><span>${note}</span></span></a>`;
}

const smallCard = (place, distance) => `<a class="mini-card" href="#/p/${place.id}">
    ${place.image ? `<img src="${esc(place.image)}" alt="" loading="lazy" style="object-position:${esc(place.coverPosition || '50% 50%')}">` : ''}
    <span><strong>${esc(place.name)}</strong><small>${formatDistance(distance)}</small></span></a>`;

const pendingCard = (item) => `<div class="pending"><h3>${esc(item.name)}</h3>
    <p class="label">${[item.city, item.note].filter(Boolean).map(esc).join('，') || '行程裡的景點'}</p>
    <p class="state">介紹準備中</p>
    <p class="actions">${link(directionsUrl(`${item.name} ${item.city || ''}`.trim()), '導航', 'button')}</p></div>`;

const itemCard = (item) => {
  const place = findPlace(item.placeId);
  return place ? bigCard(place, summary(place)) : pendingCard(item);
};

// 開啟定位後：最近的一張放大放最上面，其他由近到遠。
function nearView(trip) {
  const [first, ...rest] = rankPlaces(position, tripPlaces(trip));
  const pending = pendingItems(trip);
  return `${first ? bigCard(first.place, `距離你 ${formatDistance(first.distance)}<br>${summary(first.place)}`, first.arrived ? '你到了' : '離你最近') : ''}
    ${rest.length ? `<h2 class="section-title">接下來由近到遠</h2><div class="mini-list">${rest.map((r) => smallCard(r.place, r.distance)).join('')}</div>` : ''}
    ${pending.length ? `<h2 class="section-title">還沒有介紹的景點</h2>${pending.map(pendingCard).join('')}` : ''}`;
}

function dayView(trip) {
  const day = currentDay(trip);
  const main = day.items.filter((i) => !i.extra);
  const extra = day.items.filter((i) => i.extra);
  const dayPlaces = day.items.map((i) => findPlace(i.placeId)).filter(Boolean);
  const dayCities = cities.filter((c) => dayPlaces.some((p) => p.cityId === c.id));
  return `<nav class="days" aria-label="選擇日期">${trip.days.map((d) => `
      <button data-action="day" data-trip="${esc(trip.id)}" data-date="${esc(d.date)}"${d === day ? ' aria-current="true"' : ''}>
        <strong>${esc(d.label)}</strong>${d.weekday ? `<span>週${esc(d.weekday)}</span>` : ''}</button>`).join('')}</nav>
    <h2 class="section-title">${esc(day.title || (day.date ? `${day.label} 的景點` : '還沒排日期'))}</h2>
    ${day.note ? `<p class="note day-note">${esc(day.note)}</p>` : ''}
    ${main.map(itemCard).join('')}
    ${extra.length ? `<h2 class="section-title">備選與順路</h2>${extra.map(itemCard).join('')}` : ''}
    ${dayCities.map((c) => `<a class="next" href="#/c/${c.id}">
      <span>肚子餓了嗎</span><strong>${esc(c.name)}吃什麼</strong></a>`).join('')}
    ${dayPlaces.length ? `<section class="prose"><h2>離線使用</h2><p>現場訊號可能不穩，可以先用 Wi-Fi 把圖片存進手機。</p>
      <button class="button quiet" data-action="download-day" data-trip="${esc(trip.id)}">下載這天的圖片</button>
      <p class="small" id="download-status" role="status"></p></section>
      <p class="sample">人不在現場，也能看看抵達時的效果。
      <button class="textlink" data-action="simulate" data-place="${dayPlaces[0].id}">模擬走到${esc(dayPlaces[0].name)}</button></p>` : ''}`;
}

function cardsView(trip) {
  if (!trip.items.length) return '<p class="prose section-gap">這個行程還沒有景點。</p>';
  if (!position) return dayView(trip);
  const tab = (mode, label) => `<button data-action="mode" data-mode="${mode}" aria-pressed="${mode === cardMode}">${label}</button>`;
  return `<div class="switch">${tab('near', '離我最近')}${tab('days', '依行程')}</div>
    ${cardMode === 'near' ? nearView(trip) : dayView(trip)}`;
}

function tripView(trip, preview) {
  return `${preview ? `${topbar(`#/admin/t/${esc(trip.id)}`, '回到管理')}
      <p class="note day-note">預覽畫面。${trip.id === data.activeId ? '使用者看到的就是這個行程。' : '這個行程還沒開放，使用者看不到。'}</p>` : ''}
    <header class="masthead"><h1>${esc(trip.name)}</h1><p>旅遊跟我走，走到哪，故事就說到哪</p></header>
    <section id="gps" aria-live="polite">${gpsPanel()}</section>
    <section id="cards">${cardsView(trip)}</section>`;
}

const adminEntry = () => `<p class="prose admin-entry">${auth.isAdmin
  ? '<a class="textlink" href="#/admin">進入行程管理</a>' : '<a class="textlink" href="#/login">管理者登入</a>'}</p>`;

function homeView() {
  const trip = findTrip(data.activeId);
  return `${trip ? tripView(trip, false) : `<header class="masthead"><h1>旅遊跟我走</h1><p>走到哪，故事就說到哪</p></header>
    <p class="gps">目前沒有開放的行程</p>`}${adminEntry()}`;
}

function loginView() {
  return `${topbar('#/', '首頁')}
    <header class="plain-head"><h1>管理者登入</h1><p class="label">登入後可以管理行程，並決定使用者看到哪一個。</p></header>
    <form class="prose" data-form="login">
      <input name="user" value="admin" autocomplete="username" hidden>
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

/* ---------- 景點 ---------- */

// 返回剛才看的行程；管理者預覽時回到預覽畫面。
function tripBar() {
  const trip = findTrip(currentTripId || data.activeId);
  if (!trip) return topbar('#/', '首頁');
  return topbar(trip.id === data.activeId ? '#/' : `#/t/${esc(trip.id)}`, trip.name);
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
  return `${tripBar()}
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
  return `${tripBar()}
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
  if (!backoffice || !auth.role) return;
  const route = parseRoute(location.hash);
  // 使用者只看得到顯示中行程裡的景點；管理者可以看全部。
  const open = findTrip(data.activeId);
  const visible = auth.isAdmin ? places : open ? tripPlaces(open) : [];
  const place = visible.find((p) => p.id === route.placeId);
  const city = visible.some((p) => p.cityId === route.cityId) && findCity(route.cityId);
  const work = place && place.works.find((w) => w.id === route.workId);
  const locked = needsAdmin(route.view) && !auth.isAdmin;
  const preview = !locked && route.view === 'preview' && findTrip(route.tripId);
  if (route.view === 'home') currentTripId = data.activeId;
  if (preview) currentTripId = preview.id;
  let title = '旅遊跟我走';
  const show = (html, name) => {
    view.innerHTML = html;
    if (name) title = `${name}｜${title}`;
  };
  if (locked) afterLogin = location.hash;
  if (locked || route.view === 'login') show(loginView(), '管理者登入');
  else if (route.view === 'admin') {
    const page = backoffice.view(route);
    show(page.html, page.title);
  } else if (preview) show(tripView(preview, true), preview.name);
  else if (city) show(foodView(city), `${city.name}吃什麼`);
  else if (work) show(workView(place, work), work.title);
  else if (place && route.view === 'food') show(foodView(findCity(place.cityId), place), '附近美食');
  else if (place) show(placeView(place), place.name);
  else show(homeView());
  document.title = title;
  showChosenDay();
}

function showChosenDay() {
  const chip = view.querySelector('.days [aria-current]');
  if (chip) chip.parentElement.scrollLeft = chip.offsetLeft - 20;
}

/* ---------- 定位 ---------- */

const shown = new WeakMap();
const replace = (box, html) => {
  // 內容沒變就不重畫，避免走動時圖片閃爍。
  if (box && shown.get(box) !== html) {
    box.innerHTML = html;
    shown.set(box, html);
  }
};

function refreshCards() {
  const { view: name, tripId } = parseRoute(location.hash);
  const trip = findTrip(name === 'preview' ? tripId : data.activeId);
  replace(document.querySelector('#gps'), gpsPanel());
  const cards = document.querySelector('#cards');
  if (cards && trip) replace(cards, cardsView(trip));
  showChosenDay();
}

// 只更新卡片順序，不會把正在看的介紹換掉。
function onPosition(next) {
  if (!position) cardMode = 'near';
  position = next;
  refreshCards();
}

function stopGps(message = '') {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  position = null;
  gpsMessage = message;
  refreshCards();
}

function startGps() {
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    gpsMessage = '這個瀏覽器目前不能定位，請直接從下面選景點。';
    refreshCards();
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
  refreshCards();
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

/* ---------- 登入 ---------- */

async function submitLogin(input) {
  const problem = await auth.signIn('admin', input.password);
  if (problem) return problem;
  try { await loadTrips(); } catch {
    auth.signOut('admin');
    return '讀取行程失敗，請確認網路後再試一次。';
  }
  const target = afterLogin || '#/admin';
  afterLogin = '';
  if (location.hash === target) render();
  else location.hash = target;
  return '';
}

async function submitGate(input) {
  // 全形數字與前後空白也接受。
  const problem = await auth.signIn('viewer', input.password.normalize('NFKC').trim());
  if (problem) return problem;
  view.innerHTML = '<p class="prose">載入中…</p>';
  passGate();
  return '';
}

// 輸入正確密碼後才會載入景點資料。
function askPassword() {
  view.innerHTML = gateView();
  return new Promise((resolve) => { passGate = resolve; });
}

// 登入失效（例如換過密碼）就重新要求輸入；回傳過程中有沒有要求輸入密碼。
async function loadTrips() {
  let asked = false;
  for (;;) {
    if (!auth.role) {
      asked = true;
      await askPassword();
    }
    try {
      Object.assign(data, await store.load());
      return asked;
    } catch (error) {
      if (!(error instanceof ExpiredError)) throw error;
    }
  }
}

const forms = { gate: submitGate, login: submitLogin };

/* ---------- 事件 ---------- */

const actions = {
  'gps-start': startGps,
  'gps-stop': () => stopGps(),
  simulate({ place }) {
    const { lat, lng } = findPlace(place);
    onPosition({ lat, lng, accuracy: 10 });
    window.scrollTo(0, 0);
  },
  mode({ mode }) {
    cardMode = mode;
    refreshCards();
  },
  day({ trip, date }) {
    chosenDays.set(trip, date);
    saveDays(chosenDays);
    refreshCards();
    view.querySelector('.days').scrollIntoView();
  },
  zoom: ({ src, text }) => viewer.open(src, text),
  listen({ place, work }) {
    const item = findPlace(place);
    const piece = item.works.find((w) => w.id === work);
    speaker.start(piece ? piece.title : item.name, piece ? workSpeech(piece) : placeSpeech(item));
  },
  async 'sign-out'() {
    store.forget();
    auth.signOut('admin');
    backoffice.leave();
    try { await loadTrips(); } catch { Object.assign(data, { trips: [], activeId: '' }); }
    location.hash = '#/';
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
    const images = day.items.map((i) => findPlace(i.placeId)).filter(Boolean).flatMap(placeImages);
    downloadImages([...new Set(images)], button);
  },
};

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button) return;
  const run = actions[button.dataset.action] || (auth.isAdmin && backoffice.actions[button.dataset.action]);
  if (run) run(button.dataset, button);
});

view.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const submit = forms[form.dataset.form] || (auth.isAdmin && backoffice.forms[form.dataset.form]);
  if (!submit) return;
  const button = form.querySelector('button:not([type])');
  button.disabled = true;
  form.querySelector('.error').textContent = await submit(Object.fromEntries(new FormData(form)), form.dataset);
  button.disabled = false;
});

view.addEventListener('change', (e) => { if (auth.isAdmin) backoffice.change(e); });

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
  if (backoffice) backoffice.leave();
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

try {
  await loadTrips();
  const index = await loadJson('index');
  const loadAll = (folder) => Promise.all(index[folder].map((id) => loadJson(`${folder}/${id}`)));
  const [guideList, workList, creditMap] = await Promise.all([
    loadAll('guides'), loadAll('works'), loadJson('credits'),
  ]);
  const works = new Map(index.works.map((id, i) => [id, workList[i].works]));
  cities = guideList;
  credits = creditMap;
  places = guideList.flatMap((city) => city.places.map((place) => ({
    checked: city.checked, ...place, cityId: city.id, works: works.get(place.id) || [],
  })));
  backoffice = createBackoffice({ store, data, places, render });
  render();
} catch (error) {
  console.error(error);
  view.innerHTML = '<p class="prose">景點資料載入失敗，請確認網路後重新整理。</p>';
}

// 回到這個網頁時更新行程，管理者切換「顯示中」後，大家重新打開就會看到。
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !backoffice || auth.isAdmin) return;
  const before = JSON.stringify(data);
  let asked;
  try { asked = await loadTrips(); } catch { return; }
  if (asked || JSON.stringify(data) !== before) render();
});

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js');
