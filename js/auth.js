// 登入：使用者共用 viewer 帳號（進站密碼），管理者用 admin 帳號。密碼由 Firebase 檢查，不寫在程式裡。
import { accountEmail, FIREBASE } from './firebase-config.js';

const KEY = 'twm-auth-v1';
const SIGN_IN = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
const REFRESH = 'https://securetoken.googleapis.com/v1/token';
const EARLY_MS = 60000;
const TIMEOUT_MS = 8000;

export const needsAdmin = (view) => ['admin', 'preview'].includes(view);

// 訊號差時不要一直等，逾時就當作沒有網路。
export async function request(url, options) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try { return await fetch(url, { ...options, signal: abort.signal }); } finally { clearTimeout(timer); }
}

export class ExpiredError extends Error {}

export function createAuth(storage = window.localStorage) {
  let sessions = {};
  try { sessions = JSON.parse(storage.getItem(KEY)) || {}; } catch { /* 讀不到就重新登入 */ }
  const tokens = {};
  const persist = () => { try { storage.setItem(KEY, JSON.stringify(sessions)); } catch { /* 只在這次有效 */ } };
  const keep = (role, idToken, refreshToken, seconds) => {
    tokens[role] = { idToken, until: Date.now() + Number(seconds) * 1000 - EARLY_MS };
    sessions = { ...sessions, [role]: refreshToken };
    persist();
  };
  const auth = {
    get role() { return sessions.admin ? 'admin' : sessions.viewer ? 'viewer' : ''; },
    get isAdmin() { return Boolean(sessions.admin); },
    // 成功回傳空字串，失敗回傳要給人看的說明。
    async signIn(role, password) {
      try {
        const response = await request(`${SIGN_IN}?key=${FIREBASE.apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: accountEmail(role), password, returnSecureToken: true }),
        });
        const result = await response.json();
        if (response.ok) { keep(role, result.idToken, result.refreshToken, result.expiresIn); return ''; }
        const code = (result.error && result.error.message) || '';
        if (code.startsWith('TOO_MANY_ATTEMPTS')) return '試太多次了，請過幾分鐘再試。';
        if (/^(INVALID_|EMAIL_NOT_FOUND|MISSING_PASSWORD)/.test(code)) return '密碼不對，請再試一次。';
        console.error(code);
        return '目前無法登入，請稍後再試。';
      } catch { return '連不上網路，第一次使用需要連線。'; }
    },
    signOut(role) {
      delete tokens[role];
      const { [role]: _, ...rest } = sessions;
      sessions = rest;
      persist();
    },
    async token() {
      const { role } = auth;
      if (!role) throw new ExpiredError('沒有登入');
      if (tokens[role] && tokens[role].until > Date.now()) return tokens[role].idToken;
      const response = await request(`${REFRESH}?key=${FIREBASE.apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sessions[role] }).toString(),
      });
      const result = await response.json();
      // 換過密碼或帳號被停用時，原本的登入會失效；伺服器暫時出錯則保留登入。
      if (response.status === 400) { auth.signOut(role); throw new ExpiredError('登入已失效'); }
      if (!response.ok) throw new Error(`登入更新失敗 ${response.status}`);
      keep(role, result.id_token, result.refresh_token, result.expires_in);
      return tokens[role].idToken;
    },
  };
  return auth;
}
