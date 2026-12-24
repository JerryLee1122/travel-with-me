// 編號，以及只存在這支手機裡的個人設定。
export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

const VOICE_KEY = 'twm-voice-v2';
const DEFAULT_RATE = 1.25;

export function loadVoice() {
  try {
    const { voice = '', rate = DEFAULT_RATE } = JSON.parse(localStorage.getItem(VOICE_KEY)) || {};
    return { voice, rate };
  } catch {
    return { voice: '', rate: DEFAULT_RATE };
  }
}

// 無痕模式存不起來也沒關係，這次使用仍然有效。
export function saveVoice(data) {
  try { localStorage.setItem(VOICE_KEY, JSON.stringify(data)); } catch { /* 不影響朗讀 */ }
}

const DAY_KEY = 'twm-days-v1';

// 記住每趟旅程上次看的是哪一天，再打開時直接回到那一天。
export function loadDays() {
  try { return Object.entries(JSON.parse(localStorage.getItem(DAY_KEY)) || {}); } catch { return []; }
}

export function saveDays(days) {
  try { localStorage.setItem(DAY_KEY, JSON.stringify(Object.fromEntries(days))); } catch { /* 不影響瀏覽 */ }
}
