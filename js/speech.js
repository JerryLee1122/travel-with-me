// 語音朗讀：只用台灣中文語音，找不到就提示，不改用其他腔調。
import { pickTaiwanVoice, speechChunks, taiwanVoices } from './core.js';

const VOICE_WAIT_MS = 1500;

export function createSpeaker(onChange, synth = window.speechSynthesis, options = { voice: '', rate: 1 }) {
  let chunks = [];
  let index = 0;
  let voice = null;
  let session = 0;
  let heard = false;
  let state = { status: 'idle', title: '', message: '' };

  const set = (next) => {
    state = { ...state, ...next };
    onChange(state);
  };
  const pick = (localOnly = false) =>
    pickTaiwanVoice(synth.getVoices(), { chosen: options.voice, localOnly: localOnly || !navigator.onLine });

  // 有些手機要等一下才會列出語音。
  const findVoice = () => new Promise((resolve) => {
    const found = pick();
    if (found) { resolve(found); return; }
    const finish = () => {
      clearTimeout(timer);
      synth.removeEventListener('voiceschanged', check);
      resolve(pick());
    };
    const check = () => { if (pick()) finish(); };
    const timer = setTimeout(finish, VOICE_WAIT_MS);
    synth.addEventListener('voiceschanged', check);
  });

  // 線上語音沒有網路時會失敗，改用裝置內建的從同一句繼續。
  function useLocalVoice() {
    const backup = voice && !voice.localService ? pick(true) : null;
    if (!backup || !backup.localService) return false;
    voice = backup;
    return true;
  }

  // 一次唸一小段，避免部分瀏覽器唸太長會自己中斷，也能從同一段繼續。
  function speakNext(id) {
    if (id !== session) return;
    if (index >= chunks.length) { set({ status: 'idle' }); return; }
    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    utterance.voice = voice;
    utterance.lang = 'zh-TW';
    utterance.rate = options.rate;
    utterance.onstart = () => { heard = true; };
    utterance.onend = () => {
      if (id !== session) return;
      // 從頭到尾沒有發出聲音，直接說明，不要默默結束。
      if (!heard) {
        if (useLocalVoice()) { speakNext(id); return; }
        set({ status: 'idle', message: '這個瀏覽器沒有發出聲音，請換一個聲音，或改用 Chrome、Edge、Safari 再試。' });
        return;
      }
      index += 1;
      speakNext(id);
    };
    utterance.onerror = () => {
      if (id !== session) return;
      if (useLocalVoice()) speakNext(id);
      else set({ status: 'idle', message: '朗讀中斷了，請再按一次。' });
    };
    synth.speak(utterance);
  }

  function halt() {
    session += 1;
    if (synth) synth.cancel();
  }

  function play() {
    halt();
    set({ status: 'playing', message: '' });
    heard = false;
    speakNext(session);
  }

  return {
    async start(title, texts) {
      if (!synth) { set({ status: 'idle', message: '這個瀏覽器不支援語音朗讀。' }); return; }
      halt();
      const id = session;
      voice = await findVoice();
      if (id !== session) return;
      if (!voice) {
        set({ status: 'idle', message: '這支手機沒有台灣中文語音。請到手機設定的文字轉語音功能，下載「中文（台灣）」後再試。' });
        return;
      }
      chunks = texts.flatMap(speechChunks);
      index = 0;
      set({ title });
      play();
    },
    // Android 的 pause() 不可靠，所以暫停是停在目前這一段，繼續時從這段開頭唸。
    pause() { halt(); set({ status: 'paused' }); },
    resume: play,
    stop() {
      halt();
      if (state.status !== 'idle' || state.message) set({ status: 'idle', message: '' });
    },
    async voices() {
      if (!synth) return [];
      await findVoice();
      return taiwanVoices(synth.getVoices());
    },
    configure(next) { options = { ...options, ...next }; },
  };
}
