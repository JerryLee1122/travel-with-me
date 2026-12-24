// Firebase 網頁設定。這些是用來找到專案的識別資料，不是密碼；資料由 firestore.rules 保護。
export const FIREBASE = {
  apiKey: 'AIzaSyBSZz9O_trojLgd5tuI1XTHZA3HVNXf90o',
  projectId: 'travel-with-me-c258a',
};
// 在 Firebase Authentication 建立的兩個帳號：使用者共用 viewer，管理者用 admin。
export const accountEmail = (user) => `${user}@travel-with-me.example`;
