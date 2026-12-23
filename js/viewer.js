// 全螢幕看圖：雙指縮放、單指拖曳、點兩下放大。

const MAX_SCALE = 6;

export function createViewer(root) {
  const img = root.querySelector('img');
  const caption = root.querySelector('p');
  const closeButton = root.querySelector('button');
  const pointers = new Map();
  let scale = 1;
  let x = 0;
  let y = 0;
  let lastTap = 0;
  let moved = false;

  function apply() {
    const limitX = Math.max(0, (img.offsetWidth * scale - root.clientWidth) / 2);
    const limitY = Math.max(0, (img.offsetHeight * scale - root.clientHeight) / 2);
    x = Math.max(-limitX, Math.min(limitX, x));
    y = Math.max(-limitY, Math.min(limitY, y));
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  }

  // 以 (cx, cy) 為中心縮放，讓手指下的位置保持不動。
  function zoomTo(next, cx, cy) {
    const target = Math.max(1, Math.min(MAX_SCALE, next));
    const ox = cx - root.clientWidth / 2;
    const oy = cy - root.clientHeight / 2;
    x = ox - ((ox - x) * target) / scale;
    y = oy - ((oy - y) * target) / scale;
    scale = target;
    apply();
  }

  function gesture() {
    const [a, b] = [...pointers.values()];
    return {
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2,
      gap: Math.hypot(a.x - b.x, a.y - b.y) || 1,
    };
  }

  root.addEventListener('pointerdown', (e) => {
    if (closeButton.contains(e.target)) return;
    if (pointers.size === 0) moved = false;
    root.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size > 1) moved = true;
  });

  root.addEventListener('pointermove', (e) => {
    const previous = pointers.get(e.pointerId);
    if (!previous) return;
    const current = { x: e.clientX, y: e.clientY };
    if (pointers.size === 2) {
      const before = gesture();
      pointers.set(e.pointerId, current);
      const after = gesture();
      x += after.cx - before.cx;
      y += after.cy - before.cy;
      zoomTo((scale * after.gap) / before.gap, after.cx, after.cy);
      return;
    }
    if (Math.hypot(current.x - previous.x, current.y - previous.y) > 3) moved = true;
    x += current.x - previous.x;
    y += current.y - previous.y;
    pointers.set(e.pointerId, current);
    apply();
  });

  function release(e) {
    if (!pointers.delete(e.pointerId) || pointers.size || moved || e.type === 'pointercancel') return;
    if (e.timeStamp - lastTap < 320) {
      zoomTo(scale > 1.1 ? 1 : 2.5, e.clientX, e.clientY);
      lastTap = 0;
    } else {
      lastTap = e.timeStamp;
    }
  }
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);

  root.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomTo(scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
    },
    { passive: false }
  );

  // 開啟時加一筆瀏覽紀錄，讓手機的返回鍵只關掉大圖。
  function open(src, text) {
    img.src = src;
    img.alt = text;
    caption.textContent = text;
    scale = 1;
    x = 0;
    y = 0;
    pointers.clear();
    root.showModal();
    apply();
    history.pushState({ viewer: true }, '');
  }

  closeButton.addEventListener('click', () => history.back());
  root.addEventListener('cancel', (e) => {
    e.preventDefault();
    history.back();
  });
  window.addEventListener('popstate', () => root.open && root.close());

  return { open };
}
