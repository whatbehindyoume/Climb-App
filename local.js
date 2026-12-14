// Offline storage for the Climbing strength plan app.
// Keeps every record in IndexedDB on this phone, and stands in for the
// database the Claude version used, so the page code works unchanged.
(() => {
  'use strict';
  const DB_NAME = 'climbing-plan', STORE = 'docs', SCHEMA = 1, APP = 'climbing-strength-plan';
  let dbp = null, persistAsked = false;
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  function idb() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'path' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function op(mode, fn) {
    const d = await idb();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode), r = fn(t.objectStore(STORE));
      t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  const getRaw = path => op('readonly', s => s.get(path)).then(v => (v ? v.data : undefined));
  const putRaw = (path, data) => op('readwrite', s => s.put({ path, data, ts: Date.now() }));
  const all = () => op('readonly', s => s.getAll()).then(rows => rows || []);
  const clear = () => op('readwrite', s => s.clear());
  const putMany = list => op('readwrite', s => { list.forEach(([path, data]) => s.put({ path, data, ts: Date.now() })); });

  const subs = new Map();
  const snap = data => ({ exists: data !== undefined, data: () => clone(data), metadata: { fromCache: false } });
  function notify(path, data) { (subs.get(path) || []).forEach(cb => setTimeout(() => { try { cb(snap(data)); } catch (e) {} }, 0)); }

  const api = {
    doc(path) {
      return {
        get: () => getRaw(path).then(snap),
        set: v => {
          const d = clone(v);
          if (!persistAsked && navigator.storage && navigator.storage.persist) { persistAsked = true; navigator.storage.persist().catch(() => {}); }
          return putRaw(path, d).then(() => { lsSet('lastChange', String(Date.now())); notify(path, d); checkReminder(); });
        },
        onSnapshot(cb, err) {
          if (!subs.has(path)) subs.set(path, new Set());
          subs.get(path).add(cb);
          getRaw(path).then(d => cb(snap(d))).catch(e => err && err(e));
          return () => { const s = subs.get(path); if (s) s.delete(cb); };
        }
      };
    }
  };
  // The page asks for capabilities by name; only the local database exists offline.
  window.claude = { use: async name => (name === 'db' ? api : null) };

  // ---------- backup, export and import ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const now = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const dayStr = () => now().slice(0, 10);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const nice = ymd => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || ''); return m ? MON[+m[2] - 1] + ' ' + +m[3] + ', ' + m[1] : ymd; };
  const DAYN = { mon: 'Mon', wed: 'Wed', thu: 'Thu', fri: 'Fri' };
  function label(path) {
    let m;
    if ((m = /^sessions\/w(\d+)-(\w+)$/.exec(path))) return 'Training week ' + m[1] + ' ' + (DAYN[m[2]] || m[2]);
    if ((m = /^sessions\/practice-(\w+)$/.exec(path))) return 'Practice week ' + (DAYN[m[1]] || m[1]);
    if ((m = /^fuel\/(\d{4}-\d{2}-\d{2})$/.exec(path))) return 'Fuel ' + nice(m[1]);
    if ((m = /^fuel\/skin-(\d{4}-\d{2}-\d{2})$/.exec(path))) return 'Skin log ' + nice(m[1]);
    if (path === 'fuel/settings') return 'Fuel targets and look';
    if (path === 'fuel/saved') return 'Saved foods';
    return path;
  }
  const upd = d => (d && typeof d.updated === 'string' ? d.updated : '');
  let status = '', preview = null, dismissed = false;

  async function exportDocs() {
    const rows = await all(), docs = {};
    rows.sort((a, b) => a.path.localeCompare(b.path)).forEach(r => { docs[r.path] = r.data; });
    return docs;
  }
  async function deliver(blob, name, title) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title }); return true; }
      catch (e) { if (e && e.name === 'AbortError') return false; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return true;
  }
  async function exportJSON() {
    const docs = await exportDocs();
    const body = JSON.stringify({ app: APP, schemaVersion: SCHEMA, exported: now(), docs }, null, 1);
    const ok = await deliver(new Blob([body], { type: 'application/json' }), 'climbing-plan-backup-' + dayStr() + '.json', 'Climbing plan backup');
    if (ok) { lsSet('lastExport', String(Date.now())); status = 'Backup saved: ' + Object.keys(docs).length + ' records.'; }
    render();
  }
  const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  async function exportCSV() {
    const docs = await exportDocs(), lines = [['date', 'meal or time', 'food', 'calories', 'protein_g', 'carbs_g', 'fat_g', 'sugar_g']];
    Object.keys(docs).filter(p => /^fuel\/\d{4}-\d{2}-\d{2}$/.test(p)).sort().forEach(p => {
      (docs[p].foods || []).forEach(f => lines.push([p.slice(5), f.at || '', f.name || '', f.cal, f.p, f.c, f.f, f.s]));
    });
    const ok = await deliver(new Blob([lines.map(r => r.map(csvCell).join(',')).join('\n') + '\n'], { type: 'text/csv' }), 'food-log-' + dayStr() + '.csv', 'Food log');
    if (ok) status = 'Food log exported: ' + (lines.length - 1) + ' foods.';
    render();
  }
  async function readImport(file) {
    preview = null; status = '';
    let obj;
    try { obj = JSON.parse(await file.text()); } catch (e) { status = 'That file is not a backup from this app.'; return render(); }
    if (!obj || typeof obj.docs !== 'object' || Array.isArray(obj.docs)) { status = 'That file is not a backup from this app.'; return render(); }
    if ((obj.schemaVersion || 1) > SCHEMA) { status = 'That backup is from a newer version of the app. Update the app first.'; return render(); }
    const inc = {};
    Object.keys(obj.docs).forEach(p => { if (/^[\w-]+\/[\w-]+$/.test(p) && obj.docs[p] && typeof obj.docs[p] === 'object') inc[p] = obj.docs[p]; });
    const local = {}; (await all()).forEach(r => { local[r.path] = r.data; });
    const add = [], update = [], keep = [], same = [];
    Object.keys(inc).sort().forEach(p => {
      if (!(p in local)) add.push(p);
      else if (JSON.stringify(local[p]) === JSON.stringify(inc[p])) same.push(p);
      else if (upd(inc[p]) > upd(local[p])) update.push(p);
      else keep.push(p);
    });
    preview = { file: file.name, exported: obj.exported || '', inc, add, update, keep, same, localCount: Object.keys(local).length };
    render();
  }
  async function applyImport(mode) {
    if (!preview) return;
    const p = preview;
    try {
      if (mode === 'replace') { await clear(); await putMany(Object.keys(p.inc).map(k => [k, p.inc[k]])); }
      else await putMany(p.add.concat(p.update).map(k => [k, p.inc[k]]));
      lsSet('lastExport', lsGet('lastExport') || String(Date.now()));
      lsSet('importNote', mode === 'replace' ? 'Replaced everything with ' + Object.keys(p.inc).length + ' records from the backup.' : 'Merged: ' + p.add.length + ' added, ' + p.update.length + ' updated.');
      location.reload();
    } catch (e) { status = 'Import failed. Nothing was changed.'; preview = null; render(); }
  }
  async function checkReminder() {
    const el = $('bkwarn'); if (!el) return;
    const last = +lsGet('lastExport') || 0, has = (await all()).length > 0;
    const due = has && !dismissed && Date.now() - last > 7 * 864e5;
    el.hidden = !due;
    if (due) el.innerHTML = '<span>' + (last ? 'Your last backup was ' + Math.floor((Date.now() - last) / 864e5) + ' days ago.' : 'You have not backed up yet.') + ' Everything lives only on this phone.</span><button type="button" class="btn pri" data-bk="json">Back up now</button><button type="button" class="btn" data-bk="later">Later</button>';
  }
  function list(paths, max) {
    if (!paths.length) return '';
    return '<ul class="bkl">' + paths.slice(0, max).map(p => '<li>' + esc(label(p)) + '</li>').join('') + (paths.length > max ? '<li>and ' + (paths.length - max) + ' more</li>' : '') + '</ul>';
  }
  function render() {
    const el = $('backup'); if (!el) return;
    const last = +lsGet('lastExport') || 0;
    const ld = new Date(last);
    $('bklast').textContent = last ? 'last backup ' + MON[ld.getMonth()] + ' ' + ld.getDate() : 'not backed up yet';
    let pv = '';
    if (preview) {
      const p = preview;
      pv = '<div class="bkpv"><b>' + esc(p.file) + '</b>' + (p.exported ? ' · saved ' + esc(p.exported) : '') +
        '<p><b>Merge</b> keeps the newer version of each record: ' + p.add.length + ' new, ' + p.update.length + ' updated from the file, ' + p.keep.length + ' kept because yours is newer or the same age, ' + p.same.length + ' unchanged.</p>' +
        list(p.add.concat(p.update), 8) +
        '<p><b>Replace everything</b> deletes the ' + p.localCount + ' records on this phone and loads the ' + Object.keys(p.inc).length + ' in the file.</p>' +
        '<div class="fbtns"><button type="button" class="btn pri" data-bk="merge"' + (p.add.length + p.update.length ? '' : ' disabled') + '>Merge</button><button type="button" class="btn" data-bk="replace">Replace everything</button><button type="button" class="btn" data-bk="cancel">Cancel</button></div></div>';
    }
    $('bkbody').innerHTML =
      '<p class="hint" style="margin-top:0">Your plan, food, water and weights are stored only on this phone. Save a backup now and then, and keep it in Files, Drive or email.</p>' +
      '<div class="fbtns"><button type="button" class="btn pri" data-bk="json">Export backup</button><button type="button" class="btn" data-bk="csv">Export food log (CSV)</button><label class="btn bkin">Import backup<input type="file" id="bkfile" accept="application/json,.json"></label></div>' +
      pv + (status ? '<p class="st" role="status">' + esc(status) + '</p>' : '');
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-bk]'); if (!b) return;
    const a = b.dataset.bk;
    if (a === 'json') exportJSON();
    else if (a === 'csv') exportCSV();
    else if (a === 'later') { dismissed = true; checkReminder(); }
    else if (a === 'cancel') { preview = null; render(); }
    else if (a === 'merge' || a === 'replace') {
      if (a === 'replace' && !confirmReplace(b)) return;
      applyImport(a);
    }
  });
  // Replace is destructive: ask for a second tap instead of a browser dialog.
  function confirmReplace(b) {
    if (b.dataset.armed) return true;
    b.dataset.armed = '1'; b.textContent = 'Tap again to replace';
    setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Replace everything'; } }, 4000);
    return false;
  }
  document.addEventListener('change', e => { if (e.target.id === 'bkfile' && e.target.files[0]) readImport(e.target.files[0]); });
  document.addEventListener('DOMContentLoaded', () => {
    const note = lsGet('importNote');
    if (note) { status = note; try { localStorage.removeItem('importNote'); } catch (e) {} }
    render(); checkReminder();
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
})();
