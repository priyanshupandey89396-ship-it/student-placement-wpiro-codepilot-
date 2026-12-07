/* CodePilot front end. No build step. Monaco + JSZip load from CDNs; if Monaco can't load,
   the app falls back to plain text areas so it still works. */
(() => {
'use strict';

/* ------------------------------------------------------------------ utils */
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const basename = p => p.split('/').pop();
const dirname = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const stem = n => n.replace(/\.[^./]+$/, '');
const lineCount = s => (s ? s.split('\n').length : 0);
const fmtBytes = n => (n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB');
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

function toast(msg, type = 'ok', ms = 2800) {
  const t = document.createElement('div');
  t.className = 'toast' + (type === 'err' ? ' err' : '');
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

async function copyText(text) {
  if (!text) return toast('Nothing to copy yet.', 'err');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { return toast('Clipboard is blocked by the browser.', 'err'); }
    ta.remove();
  }
  toast('Copied to clipboard');
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const saveText = (text, name) => saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), name);

/* -------------------------------------------------------------- languages */
const LANGS = [
  { name: 'C++', ext: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'h'], out: 'cpp', monaco: 'cpp', color: '#6f9bff', target: true },
  { name: 'C', ext: ['c'], out: 'c', monaco: 'c', color: '#8aa0c8', target: true },
  { name: 'Java', ext: ['java'], out: 'java', monaco: 'java', color: '#e5895a', target: true },
  { name: 'Python', ext: ['py', 'pyw'], out: 'py', monaco: 'python', color: '#5ab0e0', target: true },
  { name: 'JavaScript', ext: ['js', 'mjs', 'cjs', 'jsx'], out: 'js', monaco: 'javascript', color: '#e6c84f', target: true },
  { name: 'TypeScript', ext: ['ts', 'tsx'], out: 'ts', monaco: 'typescript', color: '#4f93d9', target: true },
  { name: 'C#', ext: ['cs'], out: 'cs', monaco: 'csharp', color: '#8d6fd1', target: true },
  { name: 'Go', ext: ['go'], out: 'go', monaco: 'go', color: '#4fc3c8', target: true },
  { name: 'Rust', ext: ['rs'], out: 'rs', monaco: 'rust', color: '#d2784c', target: true },
  { name: 'Kotlin', ext: ['kt', 'kts'], out: 'kt', monaco: 'kotlin', color: '#b07bf0', target: true },
  { name: 'Swift', ext: ['swift'], out: 'swift', monaco: 'swift', color: '#f0794f', target: true },
  { name: 'PHP', ext: ['php'], out: 'php', monaco: 'php', color: '#8892bf', target: true },
  { name: 'Ruby', ext: ['rb'], out: 'rb', monaco: 'ruby', color: '#d9534f', target: true },
  { name: 'SQL', ext: ['sql'], out: 'sql', monaco: 'sql', color: '#d0a45a', target: true },
  { name: 'HTML', ext: ['html', 'htm'], out: 'html', monaco: 'html', color: '#e3744f' },
  { name: 'CSS', ext: ['css', 'scss'], out: 'css', monaco: 'css', color: '#58a6d9' },
  { name: 'Shell', ext: ['sh', 'bash', 'zsh'], out: 'sh', monaco: 'shell', color: '#7fc27f' },
  { name: 'JSON', ext: ['json'], out: 'json', monaco: 'json', color: '#a0a8b8' },
  { name: 'Plain text', ext: ['txt', 'md'], out: 'txt', monaco: 'plaintext', color: '#8b92a5' },
];
const langByName = n => LANGS.find(l => l.name === n) || LANGS[LANGS.length - 1];
const langByExt = fn => { const e = (fn.split('.').pop() || '').toLowerCase(); return LANGS.find(l => l.ext.includes(e)); };

function detectLang(filename, content) {
  const byExt = langByExt(filename);
  if (byExt && byExt.name !== 'Plain text') return byExt.name;
  const c = content.slice(0, 4000);
  const tests = [
    ['C++', /#include\s*<(iostream|vector|string|map)>|std::|using namespace/],
    ['C', /#include\s*<(stdio|stdlib|string)\.h>/],
    ['Java', /public\s+(static\s+)?(class|void)\s|System\.out\.print/],
    ['Python', /^\s*(def |import |from \w+ import |class \w+.*:)|print\(/m],
    ['TypeScript', /:\s*(string|number|boolean)\b.*[=)]|interface\s+\w+\s*\{/],
    ['JavaScript', /\b(const|let)\s+\w+\s*=|function\s+\w+\(|=>\s*[{(]|console\.log/],
    ['Go', /^package\s+\w+|func\s+\w+\(/m],
    ['Rust', /\bfn\s+\w+\(|let\s+mut\s|println!/],
    ['C#', /using\s+System;|namespace\s+\w+|Console\.Write/],
    ['PHP', /<\?php/],
    ['Ruby', /^\s*(def\s+\w+|puts\s|end$)/m],
    ['SQL', /\b(SELECT|INSERT INTO|CREATE TABLE)\b/i],
    ['HTML', /<!doctype html|<html[\s>]|<div[\s>]/i],
    ['Shell', /^#!\/bin\/(ba)?sh/],
  ];
  for (const [n, re] of tests) if (re.test(c)) return n;
  return 'Plain text';
}

const SAMPLE = `#include <iostream>
using namespace std;

int main() {
    int numbers[] = {5, 2, 8, 1, 9};
    int n = 5;

    for (int i = 0; i < n; i++) {
        for (int j = 0; j < n - 1; j++) {
            if (numbers[j] > numbers[j + 1]) {
                int temp = numbers[j];
                numbers[j] = numbers[j + 1];
                numbers[j + 1] = temp;
            }
        }
    }

    for (int i = 0; i < n; i++) cout << numbers[i] << " ";
    return 0;
}
`;

/* ------------------------------------------------------------------ state */
const LIMITS = { files: 40, bytes: 1_000_000, chars: 60_000, ghFiles: 20 };
const IGNORED_DIRS = ['node_modules', '.git', 'dist', 'build', 'vendor', '__pycache__', '.next', '.venv', 'target'];
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|woff2?|ttf|otf|mp[34]|mov|exe|dll|so|dylib|jar|class|o|a|bin|lock|svg|min\.js)$/i;

const S = {
  files: [],
  activeId: null,
  action: 'optimize',
  view: 'result',
  model: null,
  running: false,
  runningFile: null,
  ctrl: null,
  aiReady: null,
};
const active = () => S.files.find(f => f.id === S.activeId) || null;
const ACTION_LABEL = { optimize: 'Optimize', convert: 'Convert', explain: 'Explain', review: 'Review' };
const ACTION_DONE = { optimize: 'Optimized', convert: 'Converted', explain: 'Explained', review: 'Reviewed' };

function makeFile({ path, content, lang }) {
  const name = basename(path);
  return { id: uid(), path, name, content, lang: lang || detectLang(name, content), langAuto: !lang, out: null, status: 'idle', error: null, dirty: false };
}

/* ---------------------------------------------------------------- editors */
let mon = null;
let ED = null; // editor adapter

function loadMonaco() {
  return new Promise(resolve => {
    if (typeof window.require !== 'function' || !window.require.config) return resolve(false);
    let settled = false;
    const finish = ok => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok); } };
    const timer = setTimeout(() => finish(false), 9000);
    const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/';
    window.MonacoEnvironment = {
      getWorkerUrl: () => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(
        `self.MonacoEnvironment={baseUrl:'${base}'};importScripts('${base}vs/base/worker/workerMain.js');`),
    };
    window.require.config({ paths: { vs: base + 'vs' } });
    window.require(['vs/editor/editor.main'], () => { mon = window.monaco; finish(true); }, () => finish(false));
  });
}

function monacoAdapter() {
  const dark = document.documentElement.dataset.theme !== 'light';
  mon.editor.defineTheme('cp-dark', { base: 'vs-dark', inherit: true, rules: [], colors: {
    'editor.background': '#13161d', 'editorGutter.background': '#13161d', 'editor.lineHighlightBackground': '#1a1e28',
    'editorLineNumber.foreground': '#4b5266', 'editorLineNumber.activeForeground': '#9aa2b8', 'scrollbarSlider.background': '#2a3040aa' } });
  mon.editor.defineTheme('cp-light', { base: 'vs', inherit: true, rules: [], colors: {
    'editor.background': '#ffffff', 'editorGutter.background': '#ffffff', 'editor.lineHighlightBackground': '#f4f5f9',
    'editorLineNumber.foreground': '#a3aabb' } });
  const common = {
    theme: dark ? 'cp-dark' : 'cp-light', fontFamily: 'JetBrains Mono, ui-monospace, Menlo, Consolas, monospace',
    fontSize: 13, lineHeight: 21, minimap: { enabled: false }, scrollBeyondLastLine: false, automaticLayout: true,
    padding: { top: 12, bottom: 12 }, tabSize: 4, renderLineHighlight: 'line', smoothScrolling: true,
    fontLigatures: false, overviewRulerBorder: false, scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  };
  const origModel = mon.editor.createModel('', 'plaintext');
  const resModel = mon.editor.createModel('', 'plaintext');
  const orig = mon.editor.create($('origEditor'), { ...common, model: origModel, ariaLabel: 'Original code' });
  const res = mon.editor.create($('resEditor'), { ...common, model: resModel, readOnly: true, ariaLabel: 'Result code', renderLineHighlight: 'none' });
  const diff = mon.editor.createDiffEditor($('diffEditor'), { ...common, readOnly: true, originalEditable: false,
    renderSideBySide: true, ignoreTrimWhitespace: false, renderOverviewRuler: false });
  diff.setModel({ original: origModel, modified: resModel });
  let silent = false;
  let onChange = () => {};
  origModel.onDidChangeContent(() => { if (!silent) onChange(origModel.getValue()); });
  orig.addCommand(mon.KeyMod.CtrlCmd | mon.KeyCode.Enter, () => runOrStop());
  return {
    kind: 'monaco',
    onOrigChange(cb) { onChange = cb; },
    setOrig(text, lang) { silent = true; origModel.setValue(text); mon.editor.setModelLanguage(origModel, lang); silent = false; },
    getOrig: () => origModel.getValue(),
    setOrigLang(lang) { mon.editor.setModelLanguage(origModel, lang); },
    setRes(text, lang, follow) {
      if (resModel.getValue() !== text) resModel.setValue(text);
      mon.editor.setModelLanguage(resModel, lang);
      if (follow) res.revealLine(resModel.getLineCount());
      else res.setScrollTop(0);
    },
    layout() { orig.layout(); res.layout(); diff.layout(); },
    setTheme(isDark) { mon.editor.setTheme(isDark ? 'cp-dark' : 'cp-light'); },
    focus() { orig.focus(); },
  };
}

function fallbackAdapter() {
  const ta = document.createElement('textarea');
  ta.className = 'fallback'; ta.spellcheck = false; ta.setAttribute('aria-label', 'Original code');
  ta.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('    ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
  });
  $('origEditor').appendChild(ta);
  const pre = document.createElement('pre'); pre.className = 'fallback'; pre.tabIndex = 0;
  $('resEditor').appendChild(pre);
  const dv = document.createElement('div'); dv.className = 'fallback-diff';
  $('diffEditor').appendChild(dv);
  let onChange = () => {};
  ta.addEventListener('input', () => onChange(ta.value));
  let lastRes = '';
  return {
    kind: 'fallback',
    onOrigChange(cb) { onChange = cb; },
    setOrig(text) { ta.value = text; },
    getOrig: () => ta.value,
    setOrigLang() {},
    setRes(text, _lang, follow) { lastRes = text; pre.textContent = text; if (follow) pre.scrollTop = pre.scrollHeight; else pre.scrollTop = 0; this.renderDiff(); },
    renderDiff() {
      const a = ta.value.split('\n'), b = lastRes.split('\n');
      if (a.length * b.length > 4e6) { dv.textContent = 'This diff is too large to show without the full editor.'; return; }
      const dp = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));
      for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      let i = 0, j = 0, html = '';
      while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { html += `<div>  ${esc(a[i])}</div>`; i++; j++; }
        else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) { html += `<div class="add">+ ${esc(b[j])}</div>`; j++; }
        else { html += `<div class="del">- ${esc(a[i])}</div>`; i++; }
      }
      dv.innerHTML = html;
    },
    layout() {}, setTheme() {}, focus() { ta.focus(); },
  };
}

/* ------------------------------------------------------- notes (markdown) */
function md(src) {
  const blocks = [];
  const text = src.replace(/\r/g, '').replace(/```[\w+#-]*\n([\s\S]*?)(?:```|$)/g, (_, c) => { blocks.push(c.replace(/\n$/, '')); return `\u0000${blocks.length - 1}\u0000`; });
  const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of text.split('\n')) {
    let m;
    if ((m = line.match(/^\u0000(\d+)\u0000$/))) { close(); html += `<pre><code>${esc(blocks[m[1]])}</code></pre>`; }
    else if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { close(); html += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; }
    else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; }
    else if (!line.trim()) close();
    else { close(); html += `<p>${inline(line)}</p>`; }
  }
  close();
  return html;
}

/* --------------------------------------------------------- stream parsing */
function parseOut(raw, action) {
  const C = '<<<CODE>>>', N = '<<<NOTES>>>';
  const ci = raw.indexOf(C), ni = raw.indexOf(N);
  let code = '', notes = '';
  if (ci < 0 && ni < 0) {
    if (C.startsWith(raw.trim())) return { code: '', notes: '' };           // marker still arriving
    if (action === 'optimize' || action === 'convert') code = raw; else notes = raw;  // model ignored the format
  } else {
    if (ci >= 0) code = raw.slice(ci + C.length, ni > ci ? ni : undefined);
    if (ni >= 0) notes = raw.slice(ni + N.length);
  }
  code = code.replace(/^\s*\n/, '').replace(/\n<{1,3}[A-Z>]*$/, '').replace(/^```[\w+#-]*\n/, '').replace(/\n?```\s*$/, '').replace(/\s+$/, '');
  return { code: code ? code + '\n' : '', notes: notes.replace(/^\s+/, '').replace(/\s+$/, '') };
}

/* ----------------------------------------------------------------- render */
function renderFiles() {
  const list = $('fileList');
  list.innerHTML = S.files.map(f => {
    const L = langByName(f.lang);
    let state = '';
    if (f.status === 'busy') state = '<span class="file-state busy">Running</span>';
    else if (f.status === 'err') state = '<span class="file-state err" title="Last run failed"><svg class="ic ic-sm"><use href="#i-alert"/></svg></span>';
    else if (f.out && (f.out.code || f.out.notes)) state = `<span class="file-state done" title="${esc(ACTION_DONE[f.out.action] || 'Done')}"><svg class="ic ic-sm"><use href="#i-check"/></svg>${esc(ACTION_LABEL[f.out.action] || '')}</span>`;
    const dir = dirname(f.path);
    return `<li class="file-item${f.id === S.activeId ? ' on' : ''}" data-id="${f.id}" role="option" tabindex="0" aria-selected="${f.id === S.activeId}">
      <span class="lang-dot" style="background:${L.color}"></span>
      <span class="file-meta"><span class="file-name">${esc(f.name)}</span>${dir ? `<span class="file-dir">${esc(dir)}</span>` : ''}</span>
      ${state}
      <button class="icon-btn sm file-close" data-close="${f.id}" aria-label="Close ${esc(f.name)}"><svg class="ic"><use href="#i-x"/></svg></button></li>`;
  }).join('');
}

function renderToolbar() {
  document.querySelectorAll('#actionSeg button').forEach(b => {
    const on = b.dataset.action === S.action;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', on);
  });
  $('convertOpts').hidden = S.action !== 'convert';
  const target = $('targetLang').value;
  const label = S.action === 'convert' ? `Convert to ${target}` : ACTION_LABEL[S.action];
  const btn = $('runBtn');
  btn.classList.toggle('primary', !S.running); btn.classList.toggle('stop', S.running);
  $('runLabel').textContent = S.running ? 'Stop' : label;
  $('runIcon').innerHTML = `<use href="#i-${S.running ? 'stop' : 'play'}"/>`;
  $('runAllBtn').hidden = S.files.length < 2;
  $('runAllBtn').disabled = S.running;
  btn.title = S.running ? 'Stop generating' : 'Run (Ctrl/⌘ + Enter)';
}

function renderHeader() {
  const f = active();
  if (!f) return;
  if (document.activeElement !== $('fileNameInput')) $('fileNameInput').value = f.name;
  $('srcLang').value = f.lang;
}

function renderStatus() {
  const f = active();
  if (!f) return;
  let left = 'Ready', cls = '';
  if (f.status === 'busy') left = `Streaming from ${S.model || 'Groq'}…`;
  else if (f.status === 'err') { left = f.error || 'Something went wrong'; cls = 'err'; }
  else if (f.out && (f.out.code || f.out.notes)) {
    left = `${ACTION_DONE[f.out.action]} in ${(f.out.ms / 1000).toFixed(1)}s with ${f.out.model}`;
    if (f.out.stopped) left = 'Stopped early. Partial result kept.';
    if (f.out.truncated) left += ' (cut off at the token limit)';
    if (f.dirty) left += ' · original edited since';
    cls = f.dirty || f.out.truncated || f.out.stopped ? '' : 'ok';
  } else if (S.aiReady === false) { left = 'Add GROQ_API_KEY to your .env file and restart the server.'; cls = 'err'; }
  $('stLeft').className = cls; $('stLeft').textContent = left;
  $('stRight').textContent = `${f.lang} · ${lineCount(f.content)} lines · UTF-8`;
}

function renderResultPane() {
  const f = active();
  if (!f) return;
  const o = f.out;
  const hasCode = !!(o && o.code), hasNotes = !!(o && o.notes), hasAny = hasCode || hasNotes;
  const noCodeKind = o && !hasCode && (o.action === 'explain' || o.action === 'review');
  document.querySelector('[data-view="result"]').disabled = !!noCodeKind;
  document.querySelector('[data-view="diff"]').disabled = !!noCodeKind;
  $('notesBadge').hidden = !(hasNotes && S.view !== 'notes');

  let v = S.view;
  if (noCodeKind) v = 'notes';
  $('resEditor').hidden = v !== 'result';
  $('diffEditor').hidden = v !== 'diff';
  $('notesView').hidden = v !== 'notes';
  document.querySelectorAll('.tab').forEach(t => { const on = t.dataset.view === v; t.classList.toggle('on', on); t.setAttribute('aria-selected', on); });
  $('notesView').innerHTML = hasNotes ? md(o.notes) : '<p class="muted">No notes for this run.</p>';
  $('progress').classList.toggle('on', f.status === 'busy');

  const ov = $('resOverlay');
  if (hasAny) { ov.classList.remove('show'); }
  else {
    let card;
    if (f.status === 'busy') card = `<div class="overlay-card"><b>Waiting for ${esc(S.model || 'Groq')}…</b><p>The first lines usually arrive within a second or two.</p></div>`;
    else if (f.status === 'err') card = `<div class="overlay-card err"><svg class="ic"><use href="#i-alert"/></svg><b>That run didn't finish</b><p>${esc(f.error || 'Unknown error')}</p><button class="btn" id="retryBtn">Try again</button></div>`;
    else {
      const t = {
        optimize: ['Your optimized code appears here', 'Press Optimize. Your original stays exactly as it is.'],
        convert: ['Your converted code appears here', 'Choose a target language, then press Convert.'],
        explain: ['The explanation appears here', 'Press Explain to get purpose, flow and complexity.'],
        review: ['The review appears here', 'Press Review to get bugs, risks and fixes, most serious first.'],
      }[S.action];
      card = `<div class="overlay-card"><b>${t[0]}</b><p>${t[1]}</p></div>`;
    }
    ov.innerHTML = card; ov.classList.add('show');
  }
}

function renderAll() {
  const has = S.files.length > 0;
  $('welcome').hidden = has;
  $('editorArea').hidden = !has;
  renderFiles(); renderToolbar();
  if (has) { renderHeader(); renderResultPane(); renderStatus(); }
}

/* Push the active file into the editors (called on file switch). */
function loadActive() {
  const f = active();
  if (!f) return renderAll();
  ED.setOrig(f.content, langByName(f.lang).monaco);
  pushResult(f, false);
  if (f.out && !f.out.code && f.out.notes) S.view = 'notes';
  else if (S.view === 'notes' && f.out && f.out.code && S.action !== 'explain' && S.action !== 'review') S.view = 'result';
  renderAll();
}
function pushResult(f, follow) {
  const lang = f.out && f.out.lang ? f.out.lang : langByName(f.lang).monaco;
  ED.setRes(f.out ? f.out.code : '', lang, follow);
  if (ED.kind === 'fallback') ED.renderDiff();
}

/* --------------------------------------------------------------- file ops */
function addFiles(items, { select = true } = {}) {
  let added = 0, firstId = null;
  for (const it of items) {
    const existing = S.files.find(f => f.path === it.path);
    if (existing) { existing.content = it.content; existing.out = null; existing.status = 'idle'; existing.dirty = false; firstId = firstId || existing.id; added++; continue; }
    if (S.files.length >= LIMITS.files) { toast(`Limit reached: ${LIMITS.files} files open at once.`, 'err'); break; }
    const f = makeFile(it); S.files.push(f); firstId = firstId || f.id; added++;
  }
  if (select && firstId) { S.activeId = firstId; loadActive(); } else renderAll();
  return added;
}

function closeFile(id) {
  const i = S.files.findIndex(f => f.id === id);
  if (i < 0) return;
  if (S.runningFile && S.runningFile.id === id && S.ctrl) S.ctrl.abort();
  S.files.splice(i, 1);
  if (S.activeId === id) { S.activeId = (S.files[i] || S.files[i - 1] || {}).id || null; loadActive(); } else renderAll();
}

function selectFile(id) {
  if (id === S.activeId) return;
  S.activeId = id; loadActive();
  $('explorer').classList.remove('open');
}

function newFile() {
  let n = 1; while (S.files.some(f => f.path === `untitled${n > 1 ? n : ''}.txt`)) n++;
  addFiles([{ path: `untitled${n > 1 ? n : ''}.txt`, content: '' }]);
  ED.focus();
  toast('Empty file ready. Paste your code into the editor.');
}

async function readTextFile(file, path) {
  if (BINARY_EXT.test(file.name)) return { skip: 'binary' };
  if (file.size > LIMITS.bytes) return { skip: 'large' };
  const buf = await file.arrayBuffer();
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (text.includes('\u0000')) return { skip: 'binary' };
    return { item: { path, content: text } };
  } catch { return { skip: 'binary' }; }
}

async function ingest(entries) {
  const items = []; let skipped = 0;
  const ignored = p => p.split('/').slice(0, -1).some(seg => IGNORED_DIRS.includes(seg));
  for (const { file, path } of entries) {
    if (items.length >= LIMITS.files) { skipped++; continue; }
    if (/\.zip$/i.test(file.name)) {
      if (!window.JSZip) { toast('The zip reader failed to load. Check your connection and reload.', 'err'); continue; }
      try {
        const zip = await window.JSZip.loadAsync(file);
        for (const z of Object.values(zip.files)) {
          if (z.dir || ignored(z.name) || BINARY_EXT.test(z.name) || z.name.includes('__MACOSX')) { if (!z.dir) skipped++; continue; }
          if (items.length >= LIMITS.files) { skipped++; continue; }
          const bytes = await z.async('uint8array');
          if (bytes.length > LIMITS.bytes) { skipped++; continue; }
          try { const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (text.includes('\u0000')) throw 0; items.push({ path: z.name.replace(/^\/+/, ''), content: text }); }
          catch { skipped++; }
        }
      } catch { toast(`Couldn't open ${file.name}. Is it a valid .zip?`, 'err'); }
      continue;
    }
    if (ignored(path)) { skipped++; continue; }
    const r = await readTextFile(file, path);
    if (r.item) items.push(r.item); else skipped++;
  }
  if (!items.length) return toast(skipped ? 'Nothing importable. Binary and very large files are skipped.' : 'No files found.', 'err');
  const n = addFiles(items);
  toast(`Imported ${n} file${n > 1 ? 's' : ''}${skipped ? ` (${skipped} skipped: binary, too large or ignored folder)` : ''}`);
}

/* drag & drop, including folders */
async function walkEntry(entry, path, out) {
  if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)); out.push({ file, path: path + file.name }); }
  else if (entry.isDirectory) {
    if (IGNORED_DIRS.includes(entry.name)) return;
    const reader = entry.createReader(); let batch;
    do { batch = await new Promise((res, rej) => reader.readEntries(res, rej)); for (const e of batch) await walkEntry(e, path + entry.name + '/', out); } while (batch.length);
  }
}
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; $('dropVeil').hidden = false; } });
window.addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('dropVeil').hidden = true; } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('dropVeil').hidden = true;
  const entries = [...e.dataTransfer.items].map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  const out = [];
  if (entries.length) for (const en of entries) await walkEntry(en, '', out);
  else for (const file of e.dataTransfer.files) out.push({ file, path: file.name });
  ingest(out);
});
$('fileInput').addEventListener('change', e => { ingest([...e.target.files].map(file => ({ file, path: file.name }))); e.target.value = ''; });
$('folderInput').addEventListener('change', e => { ingest([...e.target.files].map(file => ({ file, path: file.webkitRelativePath || file.name }))); e.target.value = ''; });

/* ----------------------------------------------------------------- GitHub */
const GH = { owner: '', repo: '', ref: '', files: [] };
function ghMsg(text, err = false) { const m = $('ghMsg'); m.hidden = !text; m.textContent = text || ''; m.classList.toggle('err', err); }
async function api(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let d = {}; try { d = await r.json(); } catch { /* non-JSON error */ }
  if (!r.ok) throw new Error(d.detail || `Request failed (${r.status}). Is the server running?`);
  return d;
}
function renderGhList() {
  const q = $('ghFilter').value.trim().toLowerCase();
  const shown = GH.files.filter(f => !q || f.path.toLowerCase().includes(q));
  $('ghFiles').innerHTML = shown.slice(0, 600).map(f => `<li><label><input type="checkbox" value="${esc(f.path)}"><span>${esc(f.path)}</span><span class="sz">${fmtBytes(f.size)}</span></label></li>`).join('')
    || '<li class="muted" style="padding:10px">No files match.</li>';
  $('ghCount').textContent = `${shown.length} of ${GH.files.length} files`;
  $('ghAll').checked = false;
}
$('ghGo').addEventListener('click', async () => {
  let url = $('ghUrl').value.trim();
  if (!url) return ghMsg('Paste a repository or file link first.', true);
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const token = $('ghToken').value.trim() || undefined;
  const btn = $('ghGo'); btn.disabled = true; btn.textContent = 'Loading…'; ghMsg(''); $('ghPicker').hidden = true;
  try {
    if (/\/blob\/|raw\.githubusercontent\.com/.test(url)) {
      const d = await api('/api/github/import', { url, token });
      addFiles([{ path: d.path || d.filename, content: d.content }]);
      $('ghDialog').close(); toast(`Imported ${d.filename}`);
    } else {
      const d = await api('/api/github/tree', { url, token });
      Object.assign(GH, { owner: d.owner, repo: d.repo, ref: d.ref, files: d.files });
      if (!d.files.length) return ghMsg('No importable source files found in that repo or folder.', true);
      $('ghPicker').hidden = false; $('ghFilter').value = ''; renderGhList();
      ghMsg(`${d.owner}/${d.repo} @ ${d.ref}: pick up to ${LIMITS.ghFiles} files.${d.truncated ? ' (List truncated, use the filter or link to a subfolder.)' : ''}`);
    }
  } catch (e) { ghMsg(e.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Load'; }
});
$('ghUrl').addEventListener('keydown', e => { if (e.key === 'Enter') $('ghGo').click(); });
$('ghFilter').addEventListener('input', renderGhList);
$('ghAll').addEventListener('change', e => $('ghFiles').querySelectorAll('input').forEach(i => { i.checked = e.target.checked; }));
$('ghImport').addEventListener('click', async () => {
  const paths = [...$('ghFiles').querySelectorAll('input:checked')].map(i => i.value);
  if (!paths.length) return ghMsg('Tick at least one file.', true);
  if (paths.length > LIMITS.ghFiles) return ghMsg(`Choose ${LIMITS.ghFiles} files or fewer at a time.`, true);
  const token = $('ghToken').value.trim() || undefined;
  const btn = $('ghImport'); btn.disabled = true; const items = []; let failed = 0, done = 0;
  const queue = paths.slice();
  const worker = async () => {
    while (queue.length) {
      const path = queue.shift();
      try { const d = await api('/api/github/file', { owner: GH.owner, repo: GH.repo, ref: GH.ref, path, token }); items.push({ path: d.path, content: d.content }); }
      catch { failed++; }
      btn.textContent = `Importing ${++done}/${paths.length}…`;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  btn.disabled = false; btn.textContent = 'Import selected';
  if (items.length) { items.sort((a, b) => a.path.localeCompare(b.path)); addFiles(items); $('ghDialog').close(); toast(`Imported ${items.length} file${items.length > 1 ? 's' : ''}${failed ? `, ${failed} failed` : ''}`); }
  else ghMsg('None of those files could be imported (binary, too large or rate-limited).', true);
});
function openGithub() { ghMsg(''); $('ghPicker').hidden = true; $('ghDialog').showModal(); $('ghUrl').focus(); }

/* ---------------------------------------------------------------- running */
let lastRunAt = 0;
function runOrStop() {
  if (Date.now() - lastRunAt < 350) return; lastRunAt = Date.now();
  if (S.running) { S.ctrl && S.ctrl.abort(); return; }
  runBatch([active()]);
}

async function runBatch(files) {
  files = files.filter(Boolean);
  if (!files.length || S.running) return;
  S.running = true; S.ctrl = new AbortController(); renderToolbar();
  let ok = 0;
  for (const f of files) {
    if (S.ctrl.signal.aborted) break;
    if (await runOne(f, S.ctrl.signal)) ok++;
  }
  S.running = false; S.runningFile = null; S.ctrl = null; renderAll();
  if (files.length > 1) toast(`Finished ${ok} of ${files.length} files`);
}

async function runOne(f, signal) {
  const code = f.content;
  if (!code.trim()) { toast(`${f.name} is empty. Paste some code first.`, 'err'); return false; }
  if (code.length > LIMITS.chars) { f.status = 'err'; f.error = `${f.name} has ${code.length.toLocaleString()} characters. The limit per run is ${LIMITS.chars.toLocaleString()}. Split it into smaller files.`; renderAll(); toast(f.error, 'err', 5000); return false; }

  const action = S.action, target = $('targetLang').value;
  const t0 = performance.now();
  const outLang = action === 'convert' ? langByName(target).monaco : langByName(f.lang).monaco;
  f.out = { code: '', notes: '', filename: '', action, model: S.model, lang: outLang, ms: 0 };
  f.status = 'busy'; f.error = null; f.dirty = false; S.runningFile = f;
  if (f.id === S.activeId) { S.view = action === 'explain' || action === 'review' ? 'notes' : (S.view === 'notes' ? 'result' : S.view); pushResult(f, true); }
  renderAll();

  let raw = '', raf = 0, truncated = false;
  const paint = () => {
    raf = 0;
    const p = parseOut(raw, action); f.out.code = p.code; f.out.notes = p.notes;
    if (f.id === S.activeId) { pushResult(f, true); renderResultPane(); }
  };
  try {
    const res = await fetch('/api/transform/stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ code, filename: f.name, source_language: f.lang, action, target_language: target,
        optimize_first: action === 'convert' && $('optFirst').checked, model: S.model }),
    });
    if (!res.ok) { let d = {}; try { d = await res.json(); } catch { /* ignore */ } throw new Error(d.detail || `Server error ${res.status}`); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 2);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.meta) { f.out.filename = ev.meta.filename; f.out.model = ev.meta.model; }
        else if (ev.error) throw new Error(ev.error);
        else if (ev.t) { raw += ev.t; if (!raf) raf = requestAnimationFrame(paint); }
        else if (ev.done) truncated = !!ev.truncated;
      }
    }
    if (raf) cancelAnimationFrame(raf);
    paint();
    f.out.ms = performance.now() - t0; f.out.truncated = truncated;
    if (!f.out.code && !f.out.notes) throw new Error('The model returned an empty response. Try again or pick another model.');
    f.status = 'done';
    addHistory(f);
    if (!S.ctrl.signal.aborted) toast(`${ACTION_DONE[action]} ${f.name}`);
    renderAll();
    return true;
  } catch (e) {
    if (raf) cancelAnimationFrame(raf);
    paint(); f.out.ms = performance.now() - t0;
    if (e.name === 'AbortError') {
      f.out.stopped = true; f.status = (f.out.code || f.out.notes) ? 'done' : 'idle';
      if (!f.out.code && !f.out.notes) f.out = null;
      renderAll(); toast('Stopped');
    } else {
      const partial = f.out.code || f.out.notes;
      f.status = 'err'; f.error = e.message === 'Failed to fetch' ? 'Could not reach the CodePilot server. Is it still running?' : e.message;
      if (!partial) f.out = null;
      renderAll(); toast(f.error, 'err', 5000);
    }
    return false;
  }
}

/* ---------------------------------------------------------------- history */
const HKEY = 'codepilot.history.v2';
function addHistory(f) {
  if (!f.out || (!f.out.code && !f.out.notes)) return;
  const entry = { id: uid(), ts: Date.now(), name: f.name, path: f.path, lang: f.lang, original: f.content,
    out: { code: f.out.code, notes: f.out.notes, filename: f.out.filename, action: f.out.action, model: f.out.model, lang: f.out.lang, ms: f.out.ms } };
  let list = [entry, ...store.get(HKEY, [])].slice(0, 12);
  while (!store.set(HKEY, list) && list.length > 1) list = list.slice(0, -1);
}
const ago = ts => { const s = (Date.now() - ts) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
function renderHistory() {
  const list = store.get(HKEY, []);
  $('historyList').innerHTML = list.length ? list.map(h => `<li data-h="${h.id}"><div class="h-top"><span>${esc(h.name)}</span><span class="muted">${esc(ACTION_LABEL[h.out.action])}</span></div><div class="h-sub">${esc(h.lang)} · ${lineCount(h.original)} lines · ${esc(h.out.model || '')} · ${ago(h.ts)}</div></li>`).join('')
    : '<li class="history-empty">Finished runs show up here. They are saved only in this browser.</li>';
}
$('historyList').addEventListener('click', e => {
  const li = e.target.closest('[data-h]'); if (!li) return;
  const h = store.get(HKEY, []).find(x => x.id === li.dataset.h); if (!h) return;
  addFiles([{ path: h.path, content: h.original, lang: h.lang }]);
  const f = active(); f.out = h.out; f.status = 'done'; f.langAuto = false;
  S.action = h.out.action; loadActive(); closeDrawer();
});
const openDrawer = () => { renderHistory(); $('drawer').hidden = false; };
const closeDrawer = () => { $('drawer').hidden = true; };
$('historyBtn').addEventListener('click', () => ($('drawer').hidden ? openDrawer() : closeDrawer()));
$('closeDrawer').addEventListener('click', closeDrawer);
$('clearHistory').addEventListener('click', () => { store.set(HKEY, []); renderHistory(); });

/* -------------------------------------------------------------- downloads */
function resultPayload(f) {
  const o = f && f.out; if (!o) return null;
  if (o.code) return { text: o.code, name: o.filename || `${stem(f.name)}.${langByName(f.lang).out}`, txt: `${stem(o.filename || f.name)}.txt`, kind: 'code' };
  if (o.notes) return { text: o.notes, name: `${stem(f.name)}.${o.action}.md`, txt: `${stem(f.name)}.${o.action}.txt`, kind: 'notes' };
  return null;
}
function openMenu() {
  const f = active(), p = resultPayload(f);
  const set = (k, text, off) => { const b = document.querySelector(`[data-dl="${k}"]`); b.textContent = text; b.disabled = !!off; };
  set('res-ext', p ? `${p.kind === 'notes' ? 'Notes' : 'Result'} as ${p.name}` : 'Result in original format', !p);
  set('res-txt', p ? `${p.kind === 'notes' ? 'Notes' : 'Result'} as ${p.txt}` : 'Result as .txt', !p);
  set('orig', `Original (${f.name})`, false);
  const withOut = S.files.filter(x => resultPayload(x)).length;
  set('zip-res', `All results (.zip) · ${withOut}`, !withOut);
  set('zip-both', 'Originals and results (.zip)', !withOut);
  $('dlMenu').hidden = false; $('dlBtn').setAttribute('aria-expanded', 'true');
}
const closeMenu = () => { $('dlMenu').hidden = true; $('dlBtn').setAttribute('aria-expanded', 'false'); };
$('dlBtn').addEventListener('click', e => { e.stopPropagation(); $('dlMenu').hidden ? openMenu() : closeMenu(); });
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) closeMenu(); });
$('dlMenu').addEventListener('click', async e => {
  const k = e.target.closest('[data-dl]')?.dataset.dl; if (!k) return;
  closeMenu();
  const f = active(), p = resultPayload(f);
  if (k === 'res-ext' && p) saveText(p.text, p.name);
  else if (k === 'res-txt' && p) saveText(p.text, p.txt);
  else if (k === 'orig') saveText(f.content, f.name);
  else if (k.startsWith('zip')) {
    if (!window.JSZip) return toast('The zip library failed to load. Check your connection and reload.', 'err');
    const zip = new window.JSZip(), both = k === 'zip-both';
    for (const x of S.files) {
      const px = resultPayload(x); if (!px) continue;
      const dir = dirname(x.path);
      zip.file((both ? 'results/' : '') + dir + px.name, px.text);
      if (both) zip.file('original/' + x.path, x.content);
    }
    saveBlob(await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), both ? 'codepilot-originals-and-results.zip' : 'codepilot-results.zip');
  }
});

/* -------------------------------------------------------------- UI wiring */
function bindUI() {
  $('actionSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S.action = b.dataset.action;
    const f = active();
    if (S.action === 'convert' && f && $('targetLang').value === f.lang) $('targetLang').value = f.lang === 'Python' ? 'Java' : 'Python';
    renderToolbar(); if (f) renderResultPane();
  });
  $('targetLang').addEventListener('change', renderToolbar);
  $('runBtn').addEventListener('click', runOrStop);
  $('runAllBtn').addEventListener('click', () => runBatch(S.files.slice()));
  $('resOverlay').addEventListener('click', e => { if (e.target.id === 'retryBtn') runOrStop(); });
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => { if (t.disabled) return; S.view = t.dataset.view; renderResultPane(); ED.layout(); if (ED.renderDiff) ED.renderDiff(); }));

  $('fileList').addEventListener('click', e => {
    const c = e.target.closest('[data-close]'); if (c) return closeFile(c.dataset.close);
    const li = e.target.closest('[data-id]'); if (li) selectFile(li.dataset.id);
  });
  $('fileList').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('[data-id]'); if (li) { e.preventDefault(); selectFile(li.dataset.id); } } });
  $('clearAllBtn').addEventListener('click', () => { if (!S.files.length) return; if (!confirm('Close all files? Finished runs stay in Recent runs.')) return; if (S.ctrl) S.ctrl.abort(); S.files = []; S.activeId = null; renderAll(); });
  $('newFileBtn').addEventListener('click', newFile);
  $('wPaste').addEventListener('click', newFile);
  $('uploadBtn').addEventListener('click', () => $('fileInput').click());
  $('wUpload').addEventListener('click', () => $('fileInput').click());
  $('folderBtn').addEventListener('click', () => $('folderInput').click());
  $('githubBtn').addEventListener('click', openGithub);
  $('wGithub').addEventListener('click', openGithub);
  $('wSample').addEventListener('click', () => addFiles([{ path: 'main.cpp', content: SAMPLE }]));
  $('toggleExplorer').addEventListener('click', () => $('explorer').classList.toggle('open'));

  $('copyOrig').addEventListener('click', () => copyText(ED.getOrig()));
  $('copyRes').addEventListener('click', () => { const p = resultPayload(active()); copyText(p && p.text); });

  /* file name + language */
  $('fileNameInput').addEventListener('change', e => {
    const f = active(); if (!f) return;
    const name = e.target.value.replace(/[\\/]/g, '_').trim() || f.name;
    f.name = name; f.path = dirname(f.path) + name; e.target.value = name;
    const l = langByExt(name); if (l && l.name !== f.lang) { f.lang = l.name; f.langAuto = false; ED.setOrigLang(l.monaco); }
    renderAll();
  });
  $('fileNameInput').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('srcLang').addEventListener('change', e => { const f = active(); f.lang = e.target.value; f.langAuto = false; ED.setOrigLang(langByName(f.lang).monaco); renderAll(); });

  let detectTimer;
  ED.onOrigChange(text => {
    const f = active(); if (!f) return;
    f.content = text; if (f.out) f.dirty = true;
    renderStatus();
    clearTimeout(detectTimer);
    detectTimer = setTimeout(() => {
      if (!f.langAuto) return;
      const n = detectLang(f.name, f.content);
      if (n !== f.lang) {
        f.lang = n; ED.setOrigLang(langByName(n).monaco);
        if (/^untitled\d*\.\w+$/.test(f.name)) { f.name = f.name.replace(/\.\w+$/, '.' + langByName(n).out); f.path = dirname(f.path) + f.name; }
        renderAll();
      }
    }, 450);
  });

  /* splitter */
  const sp = $('splitter'), panes = $('panes');
  const setSplit = pct => panes.style.setProperty('--split', Math.min(78, Math.max(22, pct)) + '%');
  sp.addEventListener('pointerdown', e => {
    sp.setPointerCapture(e.pointerId); sp.classList.add('drag');
    const move = ev => { const r = panes.getBoundingClientRect(); setSplit(((ev.clientX - r.left) / r.width) * 100); };
    const up = () => { sp.classList.remove('drag'); sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); };
    sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
  });
  sp.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const cur = parseFloat(getComputedStyle(panes).getPropertyValue('--split')) || 50;
    setSplit(cur + (e.key === 'ArrowLeft' ? -3 : 3)); e.preventDefault();
  });
  sp.addEventListener('dblclick', () => setSplit(50));

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && S.files.length) { e.preventDefault(); runOrStop(); }
    if (e.key === 'Escape') { closeMenu(); closeDrawer(); $('explorer').classList.remove('open'); }
  });

  $('modelSelect').addEventListener('change', e => { S.model = e.target.value; store.set('codepilot.model', S.model); });
}

/* ------------------------------------------------------------ theme/model */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $('themeIcon').innerHTML = `<use href="#i-${t === 'dark' ? 'sun' : 'moon'}"/>`;
  $('themeBtn').setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  if (ED) ED.setTheme(t === 'dark');
}
$('themeBtn').addEventListener('click', () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('codepilot.theme', t); applyTheme(t); });

async function loadServerInfo() {
  try {
    const [h, m] = await Promise.all([fetch('/api/health').then(r => r.json()), fetch('/api/models').then(r => r.json())]);
    S.aiReady = !!h.ai_configured;
    const saved = store.get('codepilot.model', null);
    S.model = saved && m.models.includes(saved) ? saved : m.default;
    $('modelSelect').innerHTML = m.models.map(id => `<option value="${esc(id)}"${id === S.model ? ' selected' : ''}>${esc(id)}</option>`).join('');
    $('modelDot').className = 'model-dot ' + (S.aiReady ? 'ok' : 'bad');
    $('modelDot').title = S.aiReady ? 'Groq key detected' : 'GROQ_API_KEY is missing';
    if (!S.aiReady) toast('GROQ_API_KEY is missing. Add it to .env and restart the server.', 'err', 6000);
  } catch {
    S.aiReady = false;
    $('modelSelect').innerHTML = '<option>Server offline</option>';
    $('modelDot').className = 'model-dot bad';
    toast('Could not reach the CodePilot server. Start it with: uvicorn backend.main:app', 'err', 6000);
  }
  renderStatus();
}

/* ------------------------------------------------------------------- boot */
(async function boot() {
  applyTheme(store.get('codepilot.theme', 'dark'));
  $('targetLang').innerHTML = LANGS.filter(l => l.target).map(l => `<option${l.name === 'Java' ? ' selected' : ''}>${l.name}</option>`).join('');
  $('srcLang').innerHTML = LANGS.map(l => `<option>${l.name}</option>`).join('');
  renderAll();
  const ok = await loadMonaco();
  ED = ok ? monacoAdapter() : fallbackAdapter();
  if (!ok) toast('Using the basic editor because the code editor could not load from the CDN.', 'err', 5000);
  applyTheme(document.documentElement.dataset.theme);
  bindUI();
  loadServerInfo();
  window.__codepilot = { S, ED, addFiles }; // handy for debugging in the console
})();

})();
