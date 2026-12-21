// Agent WEB: živá kontrola marikmedia.cz (spouští se z cloudu: node web-check.js)
// Výstup: JSON {ok, problems[], checked[]} na stdout. Nic neodesílá (formulář jen validuje, NEODESÍLÁ).
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const BASE = 'https://marikmedia.cz';
const FORBIDDEN_PHONE = new RegExp(process.env.MM_PHONE_RE || "(?!x)x");   // zakázaný telefon předává prompt v env MM_PHONE_RE
const ANY_PHONE = /(\+420[\s\u00a0]?)?\b[67]\d{2}[\s\u00a0]?\d{3}[\s\u00a0]?\d{3}\b/;
const problems = [], checked = [], unverified = new Set();
const host = u => { try { return new URL(u).host; } catch (e) { return u; } };
const P = (page, msg) => problems.push(`${page}: ${msg}`);
function status(url) {
  try { return execFileSync('curl', ['-s', '-o', '/dev/null', '-r', '0-1023', '-L', '-w', '%{http_code}', '--max-time', '25', url]).toString(); }
  catch (e) { return 'ERR'; }
}
(async () => {
  // seznam stránek: hlavní + vše z odkazů hlavní stránky + sitemap + známé ukázky
  let pages = new Set(['/', '/soukromi/', '/ke-kotlarce/', '/ukazka-holzberg/', '/ukazka-autoskola/', '/ukazka-elektro/', '/ukazka-zahrady/']);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('mm_consent', JSON.stringify({ a: false, t: Date.now() })); } catch (e) {} });
  const page = await ctx.newPage();
  const jsErr = [];
  page.on('pageerror', e => jsErr.push(String(e).slice(0, 160)));
  // všechny weby, které běží u nás: každá složka s index.html v repu marikmedia.github.io (ukázky, /n/*, klienti) + samostatná repa
  try {
    const tree = JSON.parse(execFileSync('curl', ['-s', '--max-time', '20', 'https://api.github.com/repos/marikmedia/marikmedia.github.io/git/trees/main?recursive=1']).toString());
    for (const t of (tree.tree || [])) if (/(^|\/)index\.html$/.test(t.path) && !t.path.startsWith('.')) pages.add('/' + t.path.replace(/index\.html$/, ''));
  } catch (e) { P('repo', 'nepodařilo se načíst seznam webů z GitHubu'); }
  for (const extra of ['/ke-kotlarce/']) pages.add(extra);
  try {
    const sm = execFileSync('curl', ['-s', '--max-time', '20', BASE + '/sitemap.xml']).toString();
    for (const m of sm.matchAll(/<loc>https:\/\/marikmedia\.cz(\/[^<]*)<\/loc>/g)) pages.add(m[1]);
  } catch (e) {}
  // VŠECHNY weby, které běží u nás (user 20.12: Viktor hlídá i weby klientů a ukázky):
  // 1) každá složka s index.html v repu marikmedia.github.io (ukázky /n/, /ukazka-*, /nahled/…)
  // 2) každé další repo organizace marikmedia s GitHub Pages (weby klientů, např. ke-kotlarce) = /<repo>/
  const ghJson = path => { try { return JSON.parse(execFileSync('gh', ['api', path]).toString()); } catch (e) {
    try { return JSON.parse(execFileSync('curl', ['-s', '--max-time', '20', 'https://api.github.com/' + path]).toString()); } catch (e2) { return null; } } };
  const tree = ghJson('repos/marikmedia/marikmedia.github.io/git/trees/main?recursive=1');
  if (tree && Array.isArray(tree.tree)) for (const t of tree.tree) { const m = t.path.match(/^(.+\/)index\.html$/); if (m && !/^(\.|assets\/|node_modules\/)/.test(m[1])) pages.add('/' + m[1]); }
  const repos = ghJson('orgs/marikmedia/repos?per_page=100');
  if (Array.isArray(repos)) for (const r of repos) if (r.has_pages && r.name !== 'marikmedia.github.io' && !r.archived) pages.add('/' + r.name + '/');
  if (!tree) P('seznam webů', 'nepodařilo se načíst seznam složek z GitHubu, zkontrolovány jen známé stránky');
  const visited = new Set();
  for (const p of [...pages]) {
    if (visited.has(p)) continue; visited.add(p);
    const url = BASE + p; jsErr.length = 0;
    let resp;
    try { resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }); }
    catch (e) { P(p, 'stránka se nenačetla (' + String(e).slice(0, 80) + ')'); continue; }
    if (!resp || resp.status() >= 400) { P(p, 'HTTP ' + (resp && resp.status())); continue; }
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => {
      const abs = u => { try { return new URL(u, location.href).href; } catch (e) { return null; } };
      const vids = [...document.querySelectorAll('video')].map(v => abs(v.currentSrc || v.getAttribute('src') || v.dataset.src || (v.querySelector('source') && (v.querySelector('source').getAttribute('src') || v.querySelector('source').dataset.src)) || ''));
      const links = [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')).filter(h => h && !h.startsWith('#') && !h.startsWith('mailto:') && !h.startsWith('tel:') && !h.startsWith('javascript') && !h.includes("'+"));
      const imgs = [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') && i.complete && i.naturalWidth === 0 && i.getAttribute('loading') !== 'lazy').map(i => i.src);
      const text = document.body.innerText;
      const meta = [...document.querySelectorAll('script[type="application/ld+json"],meta[content]')].map(e => e.textContent + ' ' + (e.getAttribute('content') || '')).join(' ');
      let autoText = '';
      const auto = [...document.querySelectorAll('section,div')].find(s => /^\s*Automatizace/i.test((s.querySelector('h1,h2,h3') || {}).innerText || '') && s.innerText.length < 4000);
      if (auto) autoText = auto.innerText;
      const form = document.querySelector('#poptavka form, form#poptavka, #poptavka');
      return { vids, links: links.map(abs), imgs, text, meta, autoText, hasForm: !!form, formAction: form ? (form.getAttribute('action') || (form.querySelector('form') || {}).action || '') : '' };
    });
    checked.push(p);
    if (jsErr.length) P(p, 'chyba JavaScriptu: ' + jsErr[0]);
    // Filip 21. 12. 16:34: svůj telefon CHCE jako viditelný text v kontaktu dole na hlavním webu (/ a náhled /n/novy-web/); nikdy ale v JSON-LD/meta/llms.txt ani na ukázkách a webech klientů
    const PHONE_OK = (p === '/' || p === '/n/novy-web/');
    if (FORBIDDEN_PHONE.test(info.meta || '')) P(p, 'Filipův telefon je v údajích pro Google/AI (JSON-LD/meta)');
    if (!PHONE_OK && FORBIDDEN_PHONE.test(info.text)) P(p, 'NA WEBU JE FILIPŮV TELEFON');
    if (p === '/soukromi/' && ANY_PHONE.test(info.text)) P(p, 'na webu je telefonní číslo: ' + info.text.match(ANY_PHONE)[0]);
    if (p === '/' && /\d[\d\s\u00a0]*\s?Kč/.test(info.autoText)) P(p, 'u Automatizace je cena: ' + info.autoText.match(/[^\n]*Kč[^\n]*/)[0]);
    if (p === '/' && !info.hasForm) P(p, 'chybí poptávkový formulář #poptavka');
    for (const u of info.imgs) { const s = status(u); if (s === 'ERR' || s === '000') unverified.add(host(u)); else P(p, `nenačtený obrázek (${s}) ${u}`); }
    // videa: stáhnout začátek (206/200) + přehrát v prohlížeči
    for (const v of [...new Set(info.vids)].filter(Boolean)) {
      const s = status(v); if (s === 'ERR' || s === '000') { unverified.add(host(v)); continue; } if (!['200', '206'].includes(s)) P(p, `video nejde stáhnout (${s}): ${v}`);
    }
    const play = await page.evaluate(async () => {
      const out = [];
      for (const v of document.querySelectorAll('video')) {
        if (!v.currentSrc && v.dataset.src) { v.src = v.dataset.src; }
        v.muted = true; v.preload = 'auto';
        try { await Promise.race([v.play(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 12000))]); await new Promise(r => setTimeout(r, 1200)); out.push({ src: v.currentSrc, ok: v.currentTime > 0 || v.readyState >= 2, err: v.error ? v.error.code : null }); }
        catch (e) { out.push({ src: v.currentSrc || v.dataset.src, ok: v.readyState >= 2, err: String(e).slice(0, 60) }); }
      }
      return out;
    });
    for (const r of play) if (!r.ok) { const s = status(r.src || ''); if (s === 'ERR' || s === '000') unverified.add(host(r.src)); else P(p, `video nehraje (${r.err}): ${r.src}`); }
    // odkazy na vlastní doméně + instagram
    for (const l of [...new Set(info.links)].filter(Boolean)) {
      if (l.startsWith(BASE)) { const path = new URL(l).pathname; if (!visited.has(path) && /\/$/.test(path) && !/\.(jpg|png|webp|mp4|pdf)$/.test(path)) pages.add(path); }
      if (/fonts\.googleapis|instagram\.com|linkedin\.com/.test(l)) continue;
      const s = status(l); if (s === 'ERR' || s === '000') { unverified.add(host(l)); continue; } if (!['200', '206', '301', '302', '403', '405'].includes(s)) P(p, `nefunkční odkaz (${s}): ${l}`);
    }
    // mobil: horizontální přetékání
    for (const w of [360, 390, 414]) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(500);
      const ov = await page.evaluate(() => { const W = document.documentElement.clientWidth; const sw = document.documentElement.scrollWidth; let el = null; if (sw > W + 1) { for (const e of document.querySelectorAll('body *')) { const r = e.getBoundingClientRect(); if (r.right > W + 1 && getComputedStyle(e).position !== 'fixed' && r.width > 0) { el = (e.tagName + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '')); break; } } } return { sw, W, el }; });
      if (ov.sw > ov.W + 1) P(p, `na mobilu ${w}px přetéká do strany o ${ov.sw - ov.W}px (${ov.el})`);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
  }
  // formulář: ověřit, že prázdné odeslání ukáže českou chybu (NIC se neodešle)
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    let sent = false; page.on('request', r => { if (/web3forms\.com\/submit/.test(r.url())) sent = true; });
    const btn = page.locator('#poptavka button[type=submit], #poptavka [type=submit]').first();
    if (await btn.count()) { await btn.scrollIntoViewIfNeeded(); await btn.click({ timeout: 5000 }); await page.waitForTimeout(800);
      const msg = await page.evaluate(() => document.querySelector('#poptavka').innerText);
      if (sent) P('/', 'formulář odeslal prázdnou poptávku!');
      if (!/vypl|povinn/i.test(msg)) P('/', 'formulář po prázdném odeslání neukázal chybu');
    } else P('/', 'formulář nemá tlačítko Odeslat');
    const w3 = status('https://api.web3forms.com/'); if (w3 === 'ERR' || w3 === '000') unverified.add('api.web3forms.com'); else if (+w3 >= 500) P('/', 'Web3Forms API nefunguje (' + w3 + ')');
  } catch (e) { P('/', 'test formuláře selhal: ' + String(e).slice(0, 80)); }
  // filipvizual.github.io (web pro kamaráda)
  try {
    const r = await page.goto('https://filipvizual.github.io/', { waitUntil: 'networkidle', timeout: 45000 });
    if (!r || r.status() >= 400) P('filipvizual', 'HTTP ' + (r && r.status()));
    else { await page.waitForTimeout(1500);
      const fv = await page.evaluate(() => ({ bad: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') && i.complete && i.naturalWidth === 0).map(i => i.src), mm: !!document.querySelector('a[href*="marikmedia.cz"]'), text: document.body.innerText }));
      fv.bad.forEach(u => P('filipvizual', 'nenačtený obrázek ' + u));
      if (!fv.mm) P('filipvizual', 'chybí odkaz na marikmedia.cz');
      if (FORBIDDEN_PHONE.test(fv.text)) P('filipvizual', 'je tam Filipův telefon');
      for (const w of [360, 390, 414]) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(400); const d = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (d > 1) P('filipvizual', `na mobilu ${w}px přetéká o ${d}px`); }
      checked.push('filipvizual.github.io'); }
  } catch (e) { P('filipvizual', 'nenačetl se: ' + String(e).slice(0, 80)); }
  await browser.close();
  console.log(JSON.stringify({ ok: problems.length === 0, problems, checked, nelze_overit_z_cloudu: [...unverified] }, null, 1));
})();
