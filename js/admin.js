// 管理者登入。網站沒有後端，檢查只在瀏覽器裡進行：能避免訪客誤用，但擋不住懂技術的人。
// 因此這裡不能用來保護機密資料，帳號密碼也不要和其他服務共用。
const ACCOUNT = { user: 'admin', password: 'admin' };
const KEY = 'twm-admin-v1';
const ADMIN_VIEWS = ['new', 'add', 'import'];

export const needsAdmin = (view) => ADMIN_VIEWS.includes(view);

export function createAdmin(storage = window.localStorage) {
  let signedIn = false;
  try { signedIn = storage.getItem(KEY) === '1'; } catch { /* 讀不到就當作沒登入 */ }
  const remember = (value) => {
    signedIn = value;
    try { if (value) storage.setItem(KEY, '1'); else storage.removeItem(KEY); } catch { /* 只在這次有效 */ }
  };
  return {
    get active() { return signedIn; },
    signIn(user, password) {
      const right = user.trim() === ACCOUNT.user && password === ACCOUNT.password;
      if (right) remember(true);
      return right;
    },
    signOut() { remember(false); },
  };
}
