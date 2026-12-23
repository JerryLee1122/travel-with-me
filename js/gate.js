// 進站密碼。網站沒有後端，檢查只在瀏覽器裡進行：能擋住一般訪客，擋不住懂技術的人，不能用來保護機密資料。
// 這裡只存密碼算出的驗證碼；更換密碼時要重算 CODE（做法見 README），所有人就得重新輸入。
const CODE = 'f9bc91f956b76e0e6b0db6244798bc1c5f1a022b82ea5871e75c5965240ac574';
const SALT = 'travel-with-me';
const ROUNDS = 600000;
const KEY = 'twm-gate-v1';

export async function passwordCode(password) {
  const bytes = (text) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(SALT), iterations: ROUNDS }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createGate(storage) {
  let open = false;
  try { open = (storage || window.localStorage).getItem(KEY) === CODE; } catch { /* 讀不到就重新輸入 */ }
  return {
    get open() { return open; },
    // 全形數字與前後空白也接受。
    async enter(password) {
      if (await passwordCode(password.normalize('NFKC').trim()) !== CODE) return false;
      open = true;
      try { (storage || window.localStorage).setItem(KEY, CODE); } catch { /* 只在這次有效 */ }
      return true;
    },
  };
}
