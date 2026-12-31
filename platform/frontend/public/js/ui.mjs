// Small helpers: safe text, formats, forms, tables, charts.
import { today, validDay } from '../core/util.mjs';
export const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const inr = (n) => (n == null ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })), inr2 = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const inrShort = (n) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} lakh` : inr(n));
export const qty = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const M = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

// Calendar dates are not timestamps. Only timestamps need conversion to IST.
export function day(value) {
  if (!value) return '';
  let iso = String(value);
  if (iso.length > 10) {
    const stamp = Date.parse(iso);
    if (!Number.isFinite(stamp)) return '';
    iso = today(stamp);
  }
  if (!validDay(iso)) return '';
  const [year, month, date] = iso.split('-');
  return `${Number(date)} ${M[Number(month) - 1]} ${year}`;
}
export function when(value) {
  const label = day(value);
  if (!label) return '';
  return `${label}, ${new Date(value).toLocaleTimeString('en-IN', {
    hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
  })}`;
}
const dayFirst = (iso) => validDay(iso) ? iso.split('-').reverse().join('/') : '';
export function parseDayFirst(raw) {
  const value = String(raw ?? '').trim();
  if (!value || validDay(value)) return value;
  const parts = /^(\d{1,2})[.\s/-]+(\d{1,2}|[a-z]{3})[.\s/-]+(\d{4})$/i.exec(value)
    || /^(\d{2})(\d{2})(\d{4})$/.exec(value);
  if (!parts) return null;
  const month = /^\d+$/.test(parts[2]) ? Number(parts[2]) : M.findIndex(m => m.toLowerCase() === parts[2].toLowerCase()) + 1;
  const iso = `${parts[3]}-${String(month).padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
  return validDay(iso) ? iso : null;
}
// A locale-independent text field with an optional native calendar. Only the
// named text field participates in the form, so mm/dd cannot leak into the API.
function calendarField(attributes, value, title) {
  return `<span class="date-box"><input type="text" ${attributes} data-calendar="${h(title)}"
    value="${dayFirst(value)}" inputmode="numeric" placeholder="dd/mm/yyyy" maxlength="14"
    autocomplete="off" aria-label="${h(title)}" title="Day / month / year, e.g. 31/12/2026">
    <span class="calendar-launch"><button class="calendar-button" type="button" data-open-calendar
      aria-label="Choose ${h(title)} from calendar" title="Open calendar">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M7 14h3m3 0h3m-9 3h3"/>
      </svg></button><input class="native-calendar" type="date" tabindex="-1" aria-hidden="true" value="${validDay(value) ? value : ''}"></span></span>`;
}
function bindDates(fm) {
  fm.addEventListener('click', (event) => {
    const control = event.target.closest('[data-open-calendar]');
    if (!control) return;
    event.preventDefault();
    const field = control.closest('.date-box').querySelector('[data-calendar]');
    const picker = control.nextElementSibling;
    picker.value = parseDayFirst(field.value) || '';
    try {
      if (picker.showPicker) picker.showPicker();
      else picker.click();
    } catch {
      field.focus();
    }
  });
  fm.addEventListener('input', ({ target }) => {
    if (target.matches('[data-calendar]')) target.removeAttribute('aria-invalid');
  });
  fm.addEventListener('change', ({ target }) => {
    if (target.matches('.native-calendar')) {
      const field = target.closest('.date-box').querySelector('[data-calendar]');
      field.value = dayFirst(target.value);
      field.removeAttribute('aria-invalid');
      field.focus();
    } else if (target.matches('[data-calendar]')) {
      const iso = parseDayFirst(target.value);
      if (iso) target.value = dayFirst(iso);
    }
  });
}
const formValue = (field) => field.hasAttribute('data-calendar') ? parseDayFirst(field.value) : field.value;
const TONE = { ok: ['Active', 'Accepted', 'Approved', 'Received', 'Done', 'Paid', 'Matched', 'Closed', 'Pass', 'Resolved', 'Delivered', 'Running'], warn: ['Awaiting approval', 'Waiting', 'Sent', 'Doing', 'Open', 'Working', 'Part received', 'Part paid', 'Ordered', 'Checked', 'Onboarding', 'Enquiry', 'Changes asked', 'High', 'Raised', 'Waiting for customer', 'On hold', 'Planned'], bad: ['Blocked', 'Mismatch', 'Rejected', 'Lost', 'Cancelled', 'Critical', 'Major', 'Late', 'Overdue', 'Fail', 'Ended'] };
export const tag = (s, tone) => (s ? `<span class="tag ${tone || Object.keys(TONE).find((k) => TONE[k].includes(s)) || ''}">${h(s)}</span>` : '');
export const btn = (label, act, data = {}, cls = '') => `<button type="button" class="btn ${cls}" data-do="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${h(v)}"`).join(' ')}>${h(label)}</button>`;
export const blk = (title, body, span = 'c12', extra = '') => `<section class="blk ${span}"><div class="t"><h2>${h(title)}</h2>${extra}</div>${body}</section>`;
export const table = (cols, rows, empty = 'Nothing here yet.') => (rows.length ? `<div class="scroll"><table class="stack"><thead><tr>${cols.map((c) => `<th class="${c.r ? 'r' : ''}">${h(c.t)}</th>`).join('')}</tr></thead><tbody>${rows.map((x) => `<tr>${cols.map((c) => `<td data-l="${h(c.t)}" class="${c.r ? 'r num' : ''}">${c.f(x) ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="empty">${h(empty)}</p>`);
export function toast(msg, ms = 4200) { const t = document.getElementById('toast'); t.innerHTML = `<p>${h(msg)}</p>`; clearTimeout(toast.t); toast.t = setTimeout(() => { t.innerHTML = ''; }, ms); }
export const bars = (rows, fmt = (v) => v) => { const m = Math.max(1, ...rows.map((r) => r[1])); return `<ul class="bars">${rows.map(([k, v, note]) => `<li><span>${h(k)}</span><span class="bar"><i style="width:${v / m * 100}%"></i></span><span class="num">${h(fmt(v))}${note ? ` <span class="small mute">${h(note)}</span>` : ''}</span></li>`).join('')}</ul>`; };

export function lineChart(rows, xi, yi, { unit = '', at = null, color = 'var(--blue)' } = {}) {
  const W = 600, H = 190, L = 46, B = 24, ys = rows.map((r) => r[yi]), xs = rows.map((r) => r[xi]), lo = Math.min(0, ...ys), hi = Math.max(...ys, lo + 1e-9), x0 = xs[0], x1 = xs.at(-1) || 1, X = (v) => L + (v - x0) / ((x1 - x0) || 1) * (W - L - 8), Y = (v) => 8 + (hi - v) / (hi - lo) * (H - B - 8), f = (v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : +v.toFixed(1));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Chart of recorded values">${[0, 0.5, 1].map((k) => { const v = lo + (hi - lo) * k; return `<line x1="${L}" x2="${W - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${f(v)}</text>`; }).join('')}<text x="${L}" y="${H - 6}">${f(x0)}</text><text x="${W - 8}" y="${H - 6}" text-anchor="end">${f(x1)} ${h(unit)}</text><polyline fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" points="${rows.map((r) => `${X(r[xi]).toFixed(1)},${Y(r[yi]).toFixed(1)}`).join(' ')}"/><line class="cur" x1="${X(at ?? x0)}" x2="${X(at ?? x0)}" y1="8" y2="${H - B}" stroke="var(--or)" stroke-width="2" data-l="${L}" data-w="${W - L - 8}"/></svg>`;
}

// form({ title, fields, submit }) — field: { k, t, type, v, req, opts, help, full, cols }
export function form({ title, intro, fields, submit, label = 'Save', wide, extra }) {
  const d = document.getElementById('dlg'); d.className = wide ? 'wide' : ''; const opt = (o, v) => o.map((x) => { const [val, txt] = Array.isArray(x) ? x : [x, x]; return `<option value="${h(val)}" ${String(v ?? '') === String(val) ? 'selected' : ''}>${h(txt)}</option>`; }).join('');
  const input = (f, v, name) => { const a = `name="${h(name)}" id="f-${h(name)}" ${f.req ? 'required' : ''}`; if (f.type === 'date') return calendarField(a, v, f.t); if (f.type === 'select') return `<select ${a}>${f.req && v == null ? '<option value="">Choose…</option>' : ''}${opt(f.opts, v)}</select>`; if (f.type === 'area') return `<textarea ${a}>${h(v)}</textarea>`; if (f.type === 'file') return `<input type="file" ${a} accept="${f.accept || ''}">`; if (f.type === 'pick') return `<input ${a} list="l-${h(f.k)}" value="${h(v)}" autocomplete="off" placeholder="Type to search">`; return `<input type="${f.type || 'text'}" ${a} value="${h(v ?? '')}" ${f.type === 'number' ? `step="any" min="${f.min ?? 0}"` : ''} ${f.ph ? `placeholder="${h(f.ph)}"` : ''} ${f.type === 'password' ? 'autocomplete="new-password"' : ''}>`; };
  const lineRow = (f, r = {}, i) => `<tr>${f.cols.map((c) => `<td>${c.show ? h(c.show(r)) : `<label><span hidden>${h(c.t)}</span>${input({ ...c, k: `${f.k}-${c.k}` }, r[c.k], `${f.k}.${i}.${c.k}`)}</label>`}</td>`).join('')}${f.fixed ? '' : '<td><button type="button" class="btn s" data-rm aria-label="Remove line">×</button></td>'}</tr>`;
  const one = (f) => { if (f.html) return `<div class="full">${f.html}</div>`; if (f.type === 'check') return `<label class="ck ${f.full === false ? '' : 'full'}"><input type="checkbox" name="${f.k}" id="f-${f.k}" ${f.v ? 'checked' : ''}><span>${h(f.t)}</span></label>`; if (f.type === 'lines') return `<div class="full"><strong>${h(f.t)}</strong>${f.help ? `<p class="small mute">${h(f.help)}</p>` : ''}<div class="scroll"><table class="lines" data-lines="${f.k}"><thead><tr>${f.cols.map((c) => `<th>${h(c.t)}</th>`).join('')}${f.fixed ? '' : '<th></th>'}</tr></thead><tbody>${(f.v || [{}]).map((r, i) => lineRow(f, r, i)).join('')}</tbody></table></div>${f.fixed ? '' : `<button type="button" class="btn s" data-add="${f.k}">Add line</button>`}</div>`; return `<label class="f ${f.full || f.type === 'area' ? 'full' : ''}">${h(f.t)}${f.req ? '' : ' <span class="mute small" hidden></span>'}${input(f, f.v, f.k)}${f.help ? `<span class="small mute">${h(f.help)}</span>` : ''}</label>`; };
  const lists = fields.flatMap((f) => (f.type === 'pick' ? [f] : (f.cols || []).filter((c) => c.type === 'pick').map((c) => ({ ...c, k: `${f.k}-${c.k}` })))).map((f) => `<datalist id="l-${f.k}">${f.opts.map(([v, t]) => `<option value="${h(v)}">${h(t)}</option>`).join('')}</datalist>`).join('');
  d.innerHTML = `<form novalidate><div class="row sp"><h2>${h(title)}</h2><button type="button" class="btn s" data-x aria-label="Close">×</button></div>${intro ? `<p class="mute">${h(intro)}</p>` : ''}<div class="err" hidden role="alert"></div><div class="f2">${fields.map(one).join('')}</div>${lists}<div class="foot">${extra || ''}<button type="button" class="btn" data-x>Cancel</button><button class="btn go">${h(label)}</button></div></form>`;
  const fm = d.querySelector('form'), err = d.querySelector('.err'); let next = 1000; const fail = (m) => { err.textContent = m; err.hidden = false; d.scrollTop = 0; };
  fm.onclick = (e) => { if (e.target.closest('[data-x]')) return d.close(); const a = e.target.closest('[data-add]'), r = e.target.closest('[data-rm]'); if (a) { const f = fields.find((x) => x.k === a.dataset.add); d.querySelector(`[data-lines="${f.k}"] tbody`).insertAdjacentHTML('beforeend', lineRow(f, {}, next++)); } if (r) r.closest('tr').remove(); return undefined; };
  const read = () => { const o = {}; for (const f of fields) { if (f.html) continue; if (f.type === 'lines') { o[f.k] = [...d.querySelectorAll(`[data-lines="${f.k}"] tbody tr`)].map((tr, i) => ({ ...(f.fixed ? f.v[i] : {}), ...Object.fromEntries([...tr.querySelectorAll('[name]')].map((x) => [x.name.split('.')[2], formValue(x)])) })); continue; } const el = fm.elements.namedItem(f.k); o[f.k] = f.type === 'check' ? el.checked : f.type === 'file' ? el.files[0] : formValue(el).trim(); } return o; };
  bindDates(fm);
  fm.onsubmit = async (e) => {
    e.preventDefault();
    err.hidden = true;
    for (const field of fm.querySelectorAll('[data-calendar]')) {
      if (parseDayFirst(field.value) === null) {
        field.setAttribute('aria-invalid', 'true');
        fail(`${field.dataset.calendar}: enter a real date as dd/mm/yyyy, e.g. 31/12/2026.`);
        field.focus();
        return;
      }
    }
    const v = read(); const miss = fields.find((f) => f.req && !f.html && (v[f.k] === '' || v[f.k] == null)); if (miss) { fail(`${miss.t} is needed.`); fm.elements.namedItem(miss.k)?.focus(); return; } const b = fm.querySelector('.btn.go'); b.disabled = true; try { const keep = await submit(v); if (keep !== true) d.close(); } catch (x) { fail(x.message); } finally { b.disabled = false; } };
  if (!d.open) d.showModal(); fm.querySelector('.f2 input:not([type=checkbox]),.f2 select,.f2 textarea')?.focus(); return { d, fm, fail };
}
export function info(title, html, wide) { const d = document.getElementById('dlg'); d.className = wide ? 'wide' : ''; d.innerHTML = `<form method="dialog"><div class="row sp"><h2>${h(title)}</h2><button class="btn s" aria-label="Close">×</button></div>${html}<div class="foot"><button class="btn go">Close</button></div></form>`; if (!d.open) d.showModal(); return d; }

// Spreadsheet export or DAQ log: first row holds the column names
export function parseCSV(text) { const L = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()); const sep = (L[0].match(/\t/g) || []).length ? '\t' : (L[0].match(/;/g) || []).length > (L[0].match(/,/g) || []).length ? ';' : ','; const cut = (l) => l.split(sep).map((x) => x.trim().replace(/^"|"$/g, '')); const cols = cut(L[0]).slice(0, 8), all = L.slice(1).map((l) => cut(l).slice(0, 8).map(Number)).filter((r) => r.length === cols.length && r.every(Number.isFinite)); if (cols.length < 2 || !all.length) throw new Error('The file needs a header row and at least two columns of numbers.'); const step = Math.ceil(all.length / 1200); return { cols, rows: all.filter((_, i) => i % step === 0), total: all.length }; }
