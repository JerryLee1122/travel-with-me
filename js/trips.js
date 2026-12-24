// 行程資料的整理規則，不碰畫面與資料庫，方便單獨測試。
// 行程：{ id, name, order, start, end, days: [{ date, title, note }], items: [...] }
// 景點：{ id, order, name, city, note, day, placeId, extra }；day 是「day-1」、日期或空字串。
import { dayLabel, normalizeName, resolveItem, sortByDistance, findArrival } from './core.js';

const MAX_DAYS = 60;

export const sorted = (list) => [...list].sort((a, b) => a.order - b.order);

// 插在指定項目之前，沒指定就放最後；順序從 1 重新編號。
export function insertBefore(list, entry, beforeId = '') {
  const rest = sorted(list).filter((x) => x.id !== entry.id);
  const at = rest.findIndex((x) => x.id === beforeId);
  rest.splice(at < 0 ? rest.length : at, 0, entry);
  return rest.map((x, i) => ({ ...x, order: i + 1 }));
}

export function describeDay(date) {
  if (!date) return { label: '未排', weekday: '' };
  const n = /^day-(\d+)$/.exec(date);
  return n ? { label: `第 ${n[1]} 天`, weekday: '' } : dayLabel(date);
}

// 「第幾天」排前面，日期接在後面，未排的放最後。
const dayKey = (date) => (date.startsWith('day-') ? `0${date.slice(4).padStart(3, '0')}` : date || '9999');
const byDay = (a, b) => dayKey(a).localeCompare(dayKey(b));

// 找出每個景點對應的介紹，並依天數分組。
export function arrangeTrip(trip, places) {
  const known = new Set(places.map((p) => p.id));
  const items = sorted(trip.items).map((item) => {
    const found = known.has(item.placeId) ? item.placeId : (resolveItem(item, places) || {}).id;
    return { ...item, placeId: found || null };
  });
  const days = [...new Set(items.map((i) => i.day))].sort(byDay).map((date) => ({
    title: '', note: '', ...trip.days.find((d) => d.date === date), date, ...describeDay(date),
    items: items.filter((i) => i.day === date),
  }));
  return { ...trip, days };
}

// 可以選的天數：有出發日就列出每一天，否則列出已有的天數再多一天。
export function dayOptions(trip) {
  const used = trip.items.map((i) => i.day).filter(Boolean);
  const list = [];
  if (trip.start) {
    const end = Date.parse(trip.end || trip.start);
    for (let t = Date.parse(trip.start); t <= end && list.length < MAX_DAYS; t += 86400000) {
      list.push(new Date(t).toISOString().slice(0, 10));
    }
  } else {
    const last = Math.max(0, ...used.map((d) => Number((/^day-(\d+)$/.exec(d) || [])[1] || 0)));
    for (let n = 1; n <= last + 1; n += 1) list.push(`day-${n}`);
  }
  return [...new Set([...list, ...used])].sort(byDay);
}

// 略過行程裡已經有的景點。
export function newItems(trip, items, places) {
  const names = trip.items.flatMap((i) => {
    const place = places.find((p) => p.id === i.placeId);
    return [i.name, ...(place ? [place.name, ...place.localName.split(' / ')] : [])];
  });
  const known = new Set(names.map(normalizeName));
  return items.filter((i) => !known.has(normalizeName(i.name)));
}

// 卡片順序：已經走到的排第一，其他由近到遠；同一個景點只出現一次。
export function rankPlaces(position, places) {
  const unique = [...new Set(places)];
  const arrived = findArrival(position, unique);
  const list = sortByDistance(position, unique).map((x) => ({ ...x, arrived: x.place === arrived }));
  return [...list.filter((x) => x.arrived), ...list.filter((x) => !x.arrived)];
}

// 把 data/trips 的行程檔轉成資料庫格式。
export function fromFile(file, places, order = 1) {
  const items = file.days.flatMap((d) => [
    ...d.places.map((id) => ({ id, day: d.date, extra: false })),
    ...d.extra.map((id) => ({ id, day: d.date, extra: true })),
  ]).map(({ id, day, extra }, i) => ({
    id: `i-${id}`, order: i + 1, name: places.find((p) => p.id === id).name, city: '', note: '', day, placeId: id, extra,
  }));
  return {
    id: file.id, name: file.name, order, start: '', end: '', items,
    days: file.days.map((d) => ({ date: d.date, title: d.title || '', note: d.note || '' })),
  };
}
