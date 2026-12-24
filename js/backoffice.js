// 管理者後台：行程與景點的新增、修改、刪除、匯入、排序，以及決定使用者看到哪一個行程。
import { escapeHtml as esc, parseImport, pendingItems, requestText } from './core.js';
import { newId } from './store.js';
import { arrangeTrip, dayOptions, describeDay, fromFile, insertBefore, newItems, sorted } from './trips.js';
import { field, option, topbar } from './ui.js';

const SAVE_FAILED = '儲存失敗，請確認網路後再試一次。';

// data 是 { trips, activeId }，畫面與後台共用同一份；render 用來重畫目前頁面。
export function createBackoffice({ store, data, places, render }) {
  let preview = null;
  const findTrip = (id) => data.trips.find((t) => t.id === id);
  const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
  const head = (back, label, title, sub = '') =>
    `${topbar(back, label)}<header class="plain-head"><h1>${esc(title)}</h1>${sub ? `<p class="label">${sub}</p>` : ''}</header>`;

  async function saveTrips(trips) {
    await store.save(trips);
    const ids = new Set(trips.map((t) => t.id));
    data.trips = [...data.trips.filter((t) => !ids.has(t.id)), ...trips];
  }

  // 修改時預選目前的下一個，沒有動到這個欄位就會留在原位。
  const beforeField = (label, list, currentId) => {
    const at = list.findIndex((x) => x.id === currentId);
    const next = at < 0 ? null : list[at + 1];
    return `<label class="field"><span>${label}</span><select name="before">${option('', '放在最後')}
      ${list.filter((x) => x.id !== currentId).map((x) => option(x.id, `「${x.name}」之前`, x === next)).join('')}</select></label>`;
  };
  const itemsOn = (trip, day) => sorted(trip.items).filter((i) => i.day === day);

  /* ---------- 畫面 ---------- */

  function listView() {
    const rows = sorted(data.trips).map((trip) => {
      const active = trip.id === data.activeId;
      const pending = pendingItems(arrangeTrip(trip, places)).length;
      return `<li class="manage-card"><p class="badge${active ? ' on' : ''}">${active ? '顯示中' : '未顯示'}</p>
        <h2>${esc(trip.name)}</h2>
        <p class="label">${trip.items.length} 個景點${pending ? `，${pending} 個待製作介紹` : ''}</p>
        <p class="actions"><button class="button${active ? ' quiet' : ''}" data-action="activate" data-id="${active ? '' : esc(trip.id)}">${active ? '停止顯示' : '設為顯示中'}</button>
          <a class="button quiet" href="#/admin/t/${esc(trip.id)}">管理</a></p></li>`;
    });
    return `${head('#/', '回首頁', '行程管理', data.activeId ? '使用者只會看到「顯示中」的行程。' : '目前沒有開放的行程，使用者看不到任何景點。')}
      <section class="prose"><p class="actions"><a class="button" href="#/admin/new">新增行程</a>
        <a class="button quiet" href="#/admin/import">匯入行程</a></p>
      ${rows.length ? `<ol class="manage-list">${rows.join('')}</ol>` : '<p>還沒有行程。</p><p><button class="button" data-action="add-italy">放入做好的義大利行程</button></p>'}
      <p class="small section-gap">管理者已登入。<button class="textlink" data-action="sign-out">登出</button></p></section>`;
  }

  function tripFormView(trip) {
    return `${trip ? head(`#/admin/t/${esc(trip.id)}`, trip.name, '修改行程') : head('#/admin', '行程管理', '新增行程')}
      <form class="prose" data-form="trip" data-trip="${trip ? esc(trip.id) : ''}">
        ${field('name', '行程名稱', `required maxlength="40" placeholder="例如：京都" value="${trip ? esc(trip.name) : ''}"`)}
        ${field('start', '出發日（可不填）', `type="date" value="${trip ? esc(trip.start) : ''}"`)}
        ${field('end', '回程日（可不填）', `type="date" value="${trip ? esc(trip.end) : ''}"`)}
        ${beforeField('排在哪一個行程之前', sorted(data.trips), trip && trip.id)}
        <p class="error" role="alert"></p>
        <button class="button wide">${trip ? '儲存' : '建立行程'}</button></form>`;
  }

  function tripView(trip) {
    const active = trip.id === data.activeId;
    const { days } = arrangeTrip(trip, places);
    const pending = days.flatMap((d) => d.items).filter((i) => !i.placeId).length;
    const id = esc(trip.id);
    return `${head('#/admin', '行程管理', trip.name, active ? '顯示中，使用者看得到' : '未顯示，只有你看得到')}
      <section class="prose">
        <p class="actions"><button class="button" data-action="activate" data-id="${active ? '' : id}">${active ? '停止顯示' : '設為顯示中'}</button>
          <a class="button quiet" href="#/t/${id}">預覽</a>
          <a class="button quiet" href="#/admin/t/${id}/edit">修改名稱與日期</a></p>
        <h2>景點</h2>
        <p class="actions"><a class="button" href="#/admin/t/${id}/add">新增景點</a>
          <a class="button quiet" href="#/admin/t/${id}/import">匯入景點</a></p>
        ${pending ? `<div class="note"><p><strong>${pending} 個景點等著製作介紹。</strong>複製清單後貼給 Claude，請它查資料、寫故事、配圖。</p>
          <button class="button" data-action="copy-request" data-id="${id}">複製製作清單</button>
          <textarea id="request" readonly hidden rows="8" aria-label="製作清單"></textarea>
          <p class="small" id="copy-status" role="status"></p></div>` : ''}
        ${days.map((d) => `<h3 class="day-head">${esc(d.label)}${d.weekday ? `（${esc(d.weekday)}）` : ''}${d.title ? ` ${esc(d.title)}` : ''}</h3>
          <ol class="item-list">${d.items.map((i) => `<li><a href="#/admin/t/${id}/i/${esc(i.id)}"><span>${esc(i.name)}</span>
            <small>${[i.extra && '備選', !i.placeId && '待製作介紹'].filter(Boolean).join('，')}</small></a></li>`).join('')}</ol>`).join('')
          || '<p>還沒有景點。</p>'}
        <p class="section-gap"><button class="button quiet danger" data-action="delete-trip" data-id="${id}">刪除這個行程</button></p></section>`;
  }

  function itemFormView(trip, item) {
    const day = item ? item.day : '';
    return `${head(`#/admin/t/${esc(trip.id)}`, trip.name, item ? '修改景點' : '新增景點')}
      <form class="prose" data-form="item" data-trip="${esc(trip.id)}" data-item="${item ? esc(item.id) : ''}">
        ${field('name', '景點名稱', `required maxlength="80" placeholder="中文或當地名稱都可以" value="${item ? esc(item.name) : ''}"`)}
        ${field('city', '城市', `maxlength="40" value="${item ? esc(item.city) : ''}"`)}
        <label class="field"><span>哪一天</span><select name="day">${option('', '還沒決定', !day)}
          ${dayOptions(trip).map((d) => option(d, describeDay(d).label, d === day)).join('')}</select></label>
        <div id="before">${beforeField('插在哪一個景點之前', itemsOn(trip, day), item && item.id)}</div>
        ${field('note', '備註', `maxlength="200" placeholder="例如：有小孩同行，想聽故事" value="${item ? esc(item.note) : ''}"`)}
        <label class="choice"><input type="checkbox" name="extra"${item && item.extra ? ' checked' : ''}><span>備選或順路，有空再去</span></label>
        <p class="error" role="alert"></p>
        <button class="button wide">${item ? '儲存' : '加入行程'}</button>
        ${item ? `<p class="section-gap"><button type="button" class="button quiet danger" data-action="delete-item" data-trip="${esc(trip.id)}" data-id="${esc(item.id)}">從行程移除</button></p>` : ''}</form>`;
  }

  function importView(trip) {
    const key = trip ? trip.id : '';
    const title = trip ? '匯入景點' : '匯入行程';
    const top = trip ? head(`#/admin/t/${esc(key)}`, trip.name, title) : head('#/admin', '行程管理', title);
    if (preview && preview.key === key) {
      const detail = (i) => [i.day && describeDay(i.day).label, i.city, i.note].filter(Boolean).map(esc).join('，') || '未排日期';
      return `${top}<section class="prose"><p><strong>${trip ? '' : `「${esc(preview.name)}」`}找到 ${preview.items.length} 個景點，確認後才會存進去。</strong></p>
        ${trip ? '' : '<p>匯入後先不顯示給使用者，你檢查好再設為顯示中。</p>'}
        <ol class="preview">${preview.items.map((i) => `<li><strong>${esc(i.name)}</strong><span class="label">${detail(i)}</span></li>`).join('')}</ol>
        <p class="actions"><button class="button" data-action="import-confirm">確認匯入</button>
        <button class="button quiet" data-action="import-cancel">重新貼上</button></p></section>`;
    }
    return `${top}<form class="prose" data-form="import" data-trip="${esc(key)}">
        ${trip ? '' : field('name', '行程名稱', 'required maxlength="40" placeholder="例如：京都"')
          + beforeField('排在哪一個行程之前', sorted(data.trips))}
        <p>一行一個景點。從 Excel 複製表格貼上也可以，欄位順序是「日期、景點、城市、備註」。</p>
        <label class="field"><span>貼上景點</span>
          <textarea name="text" rows="9" placeholder="2/6&#10;圓形競技場，維羅納&#10;朱麗葉故居，維羅納"></textarea></label>
        <label class="field"><span>或選擇 CSV、文字檔</span>
          <input name="file" type="file" accept=".csv,.txt,text/csv,text/plain"></label>
        <p class="error" role="alert"></p>
        <button class="button wide">看看找到哪些景點</button>
        <p class="small section-gap">行程表格式比較複雜時，直接把 Excel 檔交給 Claude 整理會更準。</p></form>`;
  }

  function view({ page, tripId, itemId }) {
    if (page === 'new') return { html: tripFormView(null), title: '新增行程' };
    if (page === 'import' && !tripId) return { html: importView(null), title: '匯入行程' };
    const trip = findTrip(tripId);
    if (!trip) return { html: listView(), title: '行程管理' };
    if (page === 'edit') return { html: tripFormView(trip), title: '修改行程' };
    if (page === 'import') return { html: importView(trip), title: '匯入景點' };
    if (page === 'add') return { html: itemFormView(trip, null), title: '新增景點' };
    const item = trip.items.find((i) => i.id === itemId);
    if (item) return { html: itemFormView(trip, item), title: '修改景點' };
    return { html: tripView(trip), title: trip.name };
  }

  /* ---------- 表單 ---------- */

  async function submitTrip(form, { trip: id }) {
    const name = form.name.trim();
    if (!name) return '請先幫行程取個名字。';
    if (form.end && !form.start) return '請先填出發日。';
    if (form.end && form.end < form.start) return '回程日不能早於出發日。';
    const base = findTrip(id) || { id: newId('t'), days: [], items: [] };
    const trip = { ...base, name, start: form.start, end: form.end };
    await saveTrips(insertBefore(data.trips, trip, form.before));
    go(`#/admin/t/${trip.id}`);
    return '';
  }

  async function submitItem(form, { trip: tripId, item: itemId }) {
    const trip = findTrip(tripId);
    const old = trip.items.find((i) => i.id === itemId);
    const name = form.name.trim();
    if (!name) return '請填景點名稱。';
    const others = { ...trip, items: trip.items.filter((i) => i !== old) };
    if (!newItems(others, [{ name }], places).length) return '這個景點已經在行程裡了。';
    const item = {
      id: newId('i'), placeId: '', ...old, name, city: form.city.trim(), note: form.note.trim(), day: form.day, extra: Boolean(form.extra),
    };
    // 改了名字就重新對應介紹。
    if (old && old.name !== name) item.placeId = '';
    await saveTrips([{ ...trip, items: insertBefore(trip.items, item, form.before) }]);
    go(`#/admin/t/${trip.id}`);
    return '';
  }

  async function submitImport(form, { trip: tripId }) {
    const trip = findTrip(tripId);
    if (!trip && !form.name.trim()) return '請先幫行程取個名字。';
    const text = form.file && form.file.size ? await form.file.text() : form.text;
    const year = Number(trip && trip.start ? trip.start.slice(0, 4) : new Date().getFullYear());
    const found = parseImport(text, year);
    if (!found.length) return '沒有找到景點，請確認每行寫一個景點名稱。';
    const items = trip ? newItems(trip, found, places) : found;
    if (!items.length) return '這些景點都已經在行程裡了。';
    preview = { key: trip ? trip.id : '', name: trip ? '' : form.name.trim(), before: form.before || '', items };
    render();
    window.scrollTo(0, 0);
    return '';
  }

  async function confirmImport() {
    const { key, name, before, items } = preview;
    const base = findTrip(key) || { id: newId('t'), name, start: '', end: '', days: [], items: [] };
    const list = items.reduce((all, i) => insertBefore(all, { ...i, id: newId('i'), placeId: '', extra: false }), base.items);
    const trip = { ...base, items: list };
    await saveTrips(key ? [trip] : insertBefore(data.trips, trip, before));
    preview = null;
    go(`#/admin/t/${trip.id}`);
  }

  async function copyRequest(trip) {
    const box = document.querySelector('#request');
    const status = document.querySelector('#copy-status');
    box.value = requestText(arrangeTrip(trip, places));
    try {
      await navigator.clipboard.writeText(box.value);
      status.textContent = '已複製，可以貼給 Claude 了。';
    } catch {
      box.hidden = false;
      box.select();
      status.textContent = '這個瀏覽器不能自動複製，請長按上面的文字複製。';
    }
  }

  const safely = (fn) => async (...args) => {
    try { return await fn(...args); } catch (error) { console.error(error); alert(SAVE_FAILED); return undefined; }
  };
  const safeForm = (fn) => async (...args) => {
    try { return await fn(...args); } catch (error) { console.error(error); return SAVE_FAILED; }
  };

  return {
    view,
    // 換頁時放棄還沒確認的匯入。
    leave() { preview = null; },
    forms: { trip: safeForm(submitTrip), item: safeForm(submitItem), import: safeForm(submitImport) },
    actions: {
      activate: safely(async ({ id }) => {
        await store.activate(id);
        data.activeId = id;
        render();
      }),
      // 資料庫剛建立時，把原本的行程檔放進去。
      'add-italy': safely(async () => {
        const file = await (await fetch('data/trips/italy.json')).json();
        await saveTrips([fromFile(file, places)]);
        render();
      }),
      'copy-request': ({ id }) => copyRequest(findTrip(id)),
      'import-confirm': safely(confirmImport),
      'import-cancel'() { preview = null; render(); },
      'delete-item': safely(async ({ trip: tripId, id }) => {
        const trip = findTrip(tripId);
        if (!confirm(`要從行程移除「${trip.items.find((i) => i.id === id).name}」嗎？`)) return;
        await saveTrips([{ ...trip, items: trip.items.filter((i) => i.id !== id) }]);
        go(`#/admin/t/${tripId}`);
      }),
      'delete-trip': safely(async ({ id }) => {
        const shown = id === data.activeId ? '它正在顯示中，刪除後使用者會看到「目前沒有開放的行程」。' : '';
        if (!confirm(`要刪除「${findTrip(id).name}」和裡面的景點嗎？${shown}刪除後無法復原。`)) return;
        await store.remove(id, id === data.activeId);
        data.trips = data.trips.filter((t) => t.id !== id);
        if (id === data.activeId) data.activeId = '';
        go('#/admin');
      }),
    },
    // 換一天時，「插在哪一個之前」只列出那一天的景點。
    change({ target }) {
      const form = target.closest('form[data-form="item"]');
      if (!form || target.name !== 'day') return;
      form.querySelector('#before').innerHTML = beforeField('插在哪一個景點之前', itemsOn(findTrip(form.dataset.trip), target.value), form.dataset.item);
    },
  };
}
