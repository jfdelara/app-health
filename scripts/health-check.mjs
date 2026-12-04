#!/usr/bin/env node
// app-health: plain (no AI model) daily health check for the two Medibrisa web apps.
// Fee Desk  https://jfdelara.github.io/delara-medbilling/   (app at /web/)
// MedBilling Logs https://jfdelara.github.io/medbilling-logs/ (app at /web/)
// Checks at desktop (1280x800) and iPhone-size touch (390x844):
//   HTTP 200, no console errors, load < 2 s (one fresh-load recheck if slow),
//   Fee Desk code + text search < 200 ms on the full fee list, Logs "Today" screen renders after first-run setup,
//   and (when the app repos are checked out next to it) each repo's test suite on newest main.
// Writes OUT_DIR/health-report.json and OUT_DIR/health-summary.md. Exit code 1 when anything failed. Never changes the apps.
//
// Env: OUT_DIR (default ./out)  LOG_DIR (also write a dated copy there, e.g. /workspace/app-health)
//      HEALTH_TEST=bad-url      (failure-path test: points Fee Desk at a URL that 404s)
//      RUN_TESTS=1 FEEDESK_REPO_DIR=... LOGS_REPO_DIR=...   (run each repo's tests)
//      PW_CHANNEL=chrome        (use the system Chrome, as on GitHub runners)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  const tries = ['playwright-core', 'playwright', '/home/box/.local/lib/node_modules/playwright'];
  for (const t of tries) { try { return require(t); } catch (e) { /* next */ } }
  throw new Error('playwright (or playwright-core) not installed: run npm ci');
}
const { chromium } = loadPlaywright();

const OUT_DIR = path.resolve(process.env.OUT_DIR || 'out');
const TEST_MODE = process.env.HEALTH_TEST || '';
const LOAD_LIMIT_MS = 2000, SEARCH_LIMIT_MS = 200;
const FD_BASE = TEST_MODE === 'bad-url' ? 'https://jfdelara.github.io/delara-medbilling-health-test-404/' : 'https://jfdelara.github.io/delara-medbilling/';
const LOGS_BASE = 'https://jfdelara.github.io/medbilling-logs/';
const PROFILES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  iphone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 },
};

const checks = [];
const add = (id, ok, detail, evidence) => { checks.push({ id, ok, detail, ...(evidence ? { evidence } : {}) }); console.log((ok ? 'PASS ' : 'FAIL ') + id + ' - ' + detail); };
const edmonton = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Edmonton', dateStyle: 'medium', timeStyle: 'short' }).format(d);

async function openPage(browser, profile, url) {
  const ctx = await browser.newContext({ ...PROFILES[profile], timezoneId: 'America/Edmonton' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
  page.on('pageerror', e => errors.push('pageerror: ' + String(e.message || e).slice(0, 200)));
  page.on('requestfailed', r => errors.push('request failed: ' + r.url().slice(0, 120) + ' ' + (r.failure() || {}).errorText));
  let status = null, ms = null, navError = null;
  const t0 = Date.now();
  try { const r = await page.goto(url, { waitUntil: 'load', timeout: 20000 }); ms = Date.now() - t0; status = r.status(); }
  catch (e) { navError = String(e.message).split('\n')[0].slice(0, 160); }
  return { ctx, page, errors, status, ms, navError };
}

// HTTP 200 + load time (with one fresh recheck when slow) + console errors. Returns the open page for app-specific checks.
async function basicChecks(browser, key, profile, url) {
  let o = await openPage(browser, profile, url);
  const id = `${key}/${profile}`;
  add(`${id} http200`, o.status === 200, o.navError ? `${url} failed: ${o.navError}` : `${url} -> HTTP ${o.status}`);
  if (o.ms != null && o.ms >= LOAD_LIMIT_MS) {
    const first = o.ms; await o.ctx.close();
    o = await openPage(browser, profile, url);
    add(`${id} load<2s`, o.ms != null && o.ms < LOAD_LIMIT_MS, `first load ${first} ms (slow), recheck ${o.ms} ms`);
  } else add(`${id} load<2s`, o.ms != null && o.ms < LOAD_LIMIT_MS, o.ms == null ? 'did not load' : `${o.ms} ms`);
  await o.page.waitForTimeout(1200);   // let late scripts run before judging console errors
  add(`${id} no-console-errors`, o.errors.length === 0, o.errors.length ? `${o.errors.length} error(s)` : 'none', o.errors.slice(0, 4));
  return o;
}

async function feeDeskSearch(page, id) {
  try {
    await page.waitForFunction(() => /fee codes/.test(document.getElementById('dataline')?.textContent || ''), null, { timeout: 10000 });
    const info = await page.evaluate(async limit => {
      const sk = document.querySelector('#limitSkill'); if (sk && sk.checked) sk.click();   // full fee list, not just one specialty
      const total = +((/([\d,]+) fee codes/.exec(document.getElementById('dataline').textContent) || [])[1] || '0').replace(/,/g, '');
      const res = {};
      for (const [name, q, want] of [['code', '03.04A', '03.04A'], ['text', 'consult', null]]) {
        const runs = [];
        for (let i = 0; i < 4; i++) {
          const inp = document.querySelector('#q'), form = document.querySelector('#qform'); inp.value = q;
          const t0 = performance.now(); form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));   // includes rendering the results
          runs.push({ ms: Math.round(performance.now() - t0), hits: document.querySelectorAll('#results .hit').length, first: (document.querySelector('#results .hit .code') || {}).textContent || null });
        }
        res[name] = { q, want, runs };
      }
      return { total, res };
    });
    add(`${id} fee-list-size`, info.total >= 1000, `${info.total} fee codes loaded`);
    for (const name of ['code', 'text']) {
      const { q, want, runs } = info.res[name], worst = Math.max(...runs.map(r => r.ms));
      const gotHits = runs.every(r => r.hits > 0) && (!want || runs.every(r => r.first === want));
      add(`${id} search-${name}<200ms`, worst < SEARCH_LIMIT_MS && gotHits, `"${q}" worst ${worst} ms of ${runs.length}, ${runs[0].hits} result(s)${want ? ', top ' + runs[0].first : ''}`);
    }
  } catch (e) { add(`${id} search`, false, 'search check could not run: ' + String(e.message).split('\n')[0].slice(0, 160)); }
}

async function logsToday(page, id) {
  try {
    await page.waitForSelector('#setupForm:not([hidden])', { timeout: 8000 });
    await page.check('input[name=sKind][value=pin]');
    await page.fill('#sPass', '48203917'); await page.fill('#sPass2', '48203917');
    await page.check('#sAck'); await page.check('#sResp'); await page.click('#sBtn');
    await page.waitForFunction(() => !document.body.classList.contains('locked'), null, { timeout: 30000 });
    await page.waitForSelector('#tab-today table.grid', { timeout: 10000 });
    const s = await page.evaluate(() => ({
      visible: !!document.querySelector('#tab-today').offsetParent,
      selected: (document.querySelector('#tabs [aria-selected=true]') || {}).dataset?.tab,
      label: (document.getElementById('dLbl') || {}).textContent,
      rows: document.querySelectorAll('#tab-today table.grid tbody tr').length,
    }));
    add(`${id} today-screen`, s.visible && s.selected === 'today' && s.rows > 0, `Today tab shown ("${s.label}"), grid with ${s.rows} rows`);
  } catch (e) { add(`${id} today-screen`, false, 'Today screen did not render: ' + String(e.message).split('\n')[0].slice(0, 160)); }
}

function sh(cmd, args, cwd, timeoutMs = 600000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 20e6, env: { ...process.env, CI: '1' } });
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim() };
}
function runRepoTests() {
  const repos = [
    { key: 'feedesk-tests', name: 'Fee Desk', dir: process.env.FEEDESK_REPO_DIR, steps: [
      ['python3', ['-m', 'unittest', 'discover', '-s', 'tests/pipeline']],
      ['python3', ['-m', 'unittest', 'tests/mobile/test_zoom_and_taps.py']]] },
    { key: 'logs-tests', name: 'MedBilling Logs', dir: process.env.LOGS_REPO_DIR, steps: [
      ['bash', ['scripts/ci/run-tests.sh', 'unit']]] },
  ];
  for (const r of repos) {
    if (!r.dir || !fs.existsSync(r.dir)) { console.log(`SKIP ${r.key} - repo not checked out`); notes.push(`${r.name} tests skipped (repo not checked out; needs read access)`); continue; }
    const sha = sh('git', ['rev-parse', '--short', 'HEAD'], r.dir).out;
    let ok = true, tail = '';
    for (const [c, a] of r.steps) { const x = sh(c, a, r.dir); if (!x.ok) { ok = false; tail = x.out.split('\n').slice(-25).join('\n'); break; } }
    add(`${r.key} main@${sha}`, ok, ok ? `${r.name} test suite passed on main ${sha}` : `${r.name} test suite FAILED on main ${sha}`, ok ? undefined : tail);
  }
}

const notes = [];
const started = new Date();
const launchOpts = process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {};
const browser = await chromium.launch(launchOpts);
try {
  for (const profile of Object.keys(PROFILES)) {
    for (const [key, url, kind] of [
      ['feedesk-landing', FD_BASE, 'plain'], ['feedesk-app', FD_BASE + 'web/', 'feedesk'],
      ['logs-landing', LOGS_BASE, 'plain'], ['logs-app', LOGS_BASE + 'web/', 'logs']]) {
      let o;
      try {
        o = await basicChecks(browser, key, profile, url);
        if (kind === 'feedesk') await feeDeskSearch(o.page, `${key}/${profile}`);
        if (kind === 'logs') await logsToday(o.page, `${key}/${profile}`);
      } catch (e) { add(`${key}/${profile} run`, false, 'check crashed: ' + String(e.message).split('\n')[0].slice(0, 200)); }
      finally { if (o) await o.ctx.close().catch(() => {}); }
    }
  }
} finally { await browser.close(); }
if (process.env.RUN_TESTS === '1') runRepoTests(); else notes.push('repo tests not run in this mode');

const failed = checks.filter(c => !c.ok);
const report = { started: started.toISOString(), startedEdmonton: edmonton(started), testMode: TEST_MODE || null, ok: failed.length === 0, total: checks.length, failed: failed.length, notes, checks };
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'health-report.json'), JSON.stringify(report, null, 2));
const md = [`# App health ${report.startedEdmonton} (America/Edmonton)${TEST_MODE ? ' [TEST MODE: ' + TEST_MODE + ']' : ''}`, '',
  failed.length ? `**${failed.length} of ${checks.length} checks failed**` : `All ${checks.length} checks passed`, ''];
for (const c of failed) { md.push(`- FAIL ${c.id}: ${c.detail}`); if (c.evidence) md.push('  ```', ...[].concat(c.evidence).map(x => '  ' + String(x).replace(/\n/g, '\n  ')), '  ```'); }
if (failed.length) md.push('');
for (const c of checks.filter(c => c.ok)) md.push(`- ok ${c.id}: ${c.detail}`);
for (const n of notes) md.push(`- note: ${n}`);
fs.writeFileSync(path.join(OUT_DIR, 'health-summary.md'), md.join('\n') + '\n');
if (process.env.LOG_DIR) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Edmonton' }).format(started);
  fs.writeFileSync(path.join(process.env.LOG_DIR, `${day}-script${TEST_MODE ? '-test' : ''}.md`), md.join('\n') + '\n');
}
console.log(`\n${report.ok ? 'ALL PASS' : 'FAILED ' + failed.length}/${checks.length}`);
process.exit(report.ok ? 0 : 1);
