// 行程資料庫（Firestore）。trips/<編號> 存行程，config/display 的 activeId 是「顯示中」的行程。
import { request, ExpiredError } from './auth.js';
import { FIREBASE } from './firebase-config.js';

const CACHE = 'twm-trips-cache-v1';
const ROOT = `projects/${FIREBASE.projectId}/databases/(default)/documents`;
const API = `https://firestore.googleapis.com/v1/${ROOT}`;

// Firestore 的資料格式會標明型別，這裡負責和一般物件互轉。
export function encode(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: encodeFields(value) } };
}
const encodeFields = (object) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, encode(v)]));

export function decode(value) {
  if ('integerValue' in value) return Number(value.integerValue);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decode);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  return Object.values(value)[0];
}
const decodeFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)]));

const toTrip = (doc) => ({ id: doc.name.split('/').pop(), ...decodeFields(doc.fields) });
const setDoc = (path, data) => ({ update: { name: `${ROOT}/${path}`, fields: encodeFields(data) } });

export function createStore(auth, storage = window.localStorage) {
  const cacheKey = () => `${CACHE}-${auth.role}`;

  async function call(path, body) {
    const options = { headers: { Authorization: `Bearer ${await auth.token()}` } };
    if (body) Object.assign(options, { method: 'POST', body: JSON.stringify(body) });
    const response = await request(`${API}${path}`, options);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`資料庫回應 ${response.status}`);
    return response.json();
  }
  const commit = (writes) => call(':commit', { writes });

  async function allTrips() {
    const trips = [];
    let next = '';
    do {
      const page = (await call(`/trips?pageSize=100${next && `&pageToken=${encodeURIComponent(next)}`}`)) || {};
      trips.push(...(page.documents || []).map(toTrip));
      next = page.nextPageToken || '';
    } while (next);
    return trips;
  }

  async function fetchAll() {
    const display = await call('/config/display');
    const activeId = display ? decodeFields(display.fields).activeId : '';
    if (auth.isAdmin) return { trips: await allTrips(), activeId };
    // 使用者只讀得到顯示中的行程。
    const doc = activeId && await call(`/trips/${activeId}`);
    return doc ? { trips: [toTrip(doc)], activeId } : { trips: [], activeId: '' };
  }

  return {
    // 連不上時改用上次存在手機裡的內容；登入失效則交給畫面重新要求登入。
    async load() {
      try {
        const data = await fetchAll();
        try { storage.setItem(cacheKey(), JSON.stringify(data)); } catch { /* 沒有離線備份也能使用 */ }
        return data;
      } catch (error) {
        if (error instanceof ExpiredError) throw error;
        let cached = null;
        try { cached = JSON.parse(storage.getItem(cacheKey())); } catch { /* 當作沒有備份 */ }
        if (cached) return cached;
        throw error;
      }
    },
    save: (trips) => commit(trips.map(({ id, ...trip }) => setDoc(`trips/${id}`, trip))),
    activate: (id) => commit([setDoc('config/display', { activeId: id })]),
    remove: (id, wasActive) => commit([
      { delete: `${ROOT}/trips/${id}` },
      ...(wasActive ? [setDoc('config/display', { activeId: '' })] : []),
    ]),
    // 登出時清掉備份，避免未顯示的行程留在共用的裝置上。
    forget() { try { storage.removeItem(cacheKey()); } catch { /* 沒有備份 */ } },
  };
}
