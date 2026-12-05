// AI asistent sulc3d.cz – bublina vpravo dole, backend /api/chat (Cloudflare Workers AI)
// Zkušební provoz: zobrazí se jen po otevření webu s ?asistent=1 (vypnout: ?asistent=0). Pro všechny: ENABLED = true.
(function () {
  const ENABLED = false;
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('asistent') === '1') localStorage.setItem('sulc3d-asistent', '1');
    if (q.get('asistent') === '0') localStorage.removeItem('sulc3d-asistent');
  } catch {}
  let on = ENABLED;
  try { on = on || localStorage.getItem('sulc3d-asistent') === '1'; } catch {}
  if (!on) return;

  const KEY = 'sulc3d-chat';
  const HELLO = 'Dobrý den! Jsem AI asistent sulc3d.cz. Poradím s 3D tiskem, materiály a konfigurátory, pomůžu založit poptávku nebo zjistit stav zakázky. S čím mohu pomoct?';
  const CHIPS = ['Kolik stojí 3D tisk?', 'Nemám 3D model, jen fotku dílu', 'Jaký materiál zvolit?', 'Stav mé zakázky', 'Chci poptat díl'];
  let msgs = [];
  try { msgs = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch {}
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30))); } catch {} };

  const css = `
  .s3a-btn{position:fixed;right:18px;bottom:18px;z-index:9998;border:none;border-radius:50px;padding:0.8rem 1.15rem;font:700 15px Inter,system-ui,sans-serif;color:#fff;cursor:pointer;background:linear-gradient(135deg,#4f7bef,#8b5cf6);box-shadow:0 8px 28px rgba(79,123,239,.45);display:flex;align-items:center;gap:.45rem}
  .s3a-btn:hover{transform:translateY(-1px)}
  .s3a-box{position:fixed;right:18px;bottom:80px;z-index:9999;width:370px;max-width:calc(100vw - 24px);height:560px;max-height:calc(100vh - 110px);display:none;flex-direction:column;background:#111726;color:#e6e9f2;border:1px solid #2a3350;border-radius:18px;box-shadow:0 18px 60px rgba(0,0,0,.5);overflow:hidden;font:14.5px/1.5 Inter,system-ui,sans-serif}
  .s3a-box.open{display:flex}
  .s3a-head{display:flex;align-items:center;justify-content:space-between;padding:.8rem 1rem;background:linear-gradient(135deg,#4f7bef22,#8b5cf622);border-bottom:1px solid #2a3350}
  .s3a-head b{font-size:15px}.s3a-head small{display:block;color:#9aa3bd;font-size:12px;font-weight:400}
  .s3a-x{background:none;border:none;color:#9aa3bd;font-size:22px;cursor:pointer;line-height:1}
  .s3a-log{flex:1;overflow-y:auto;padding:1rem;display:flex;flex-direction:column;gap:.6rem}
  .s3a-m{max-width:86%;padding:.55rem .8rem;border-radius:14px;white-space:normal;word-wrap:break-word}
  .s3a-m a{color:#8fa9f5;font-weight:600}
  .s3a-a{background:#1b2338;align-self:flex-start;border-bottom-left-radius:4px}
  .s3a-u{background:linear-gradient(135deg,#4f7bef,#7b63f0);color:#fff;align-self:flex-end;border-bottom-right-radius:4px}
  .s3a-u a{color:#fff}
  .s3a-card{align-self:flex-start;background:#13261f;border:1px solid #2f6b55;color:#bff0d9;border-radius:12px;padding:.5rem .75rem;font-size:13.5px}
  .s3a-card a{color:#7ee2b5;font-weight:700}
  .s3a-chips{display:flex;flex-wrap:wrap;gap:.4rem;padding:0 1rem .6rem}
  .s3a-chips button{background:#1b2338;border:1px solid #2a3350;color:#cfd6ea;border-radius:50px;padding:.35rem .7rem;font:inherit;font-size:13px;cursor:pointer}
  .s3a-chips button:hover{border-color:#4f7bef}
  .s3a-form{display:flex;gap:.5rem;padding:.7rem;border-top:1px solid #2a3350}
  .s3a-form textarea{flex:1;resize:none;background:#0c111d;border:1px solid #2a3350;border-radius:12px;color:#e6e9f2;font:inherit;padding:.55rem .7rem;height:42px;max-height:110px}
  .s3a-form button{border:none;border-radius:12px;padding:0 1rem;font:700 14px Inter,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#4f7bef,#8b5cf6);cursor:pointer}
  .s3a-form button:disabled{opacity:.5;cursor:default}
  .s3a-foot{padding:0 .9rem .6rem;color:#7d86a0;font-size:11.5px;text-align:center}
  .s3a-foot a{color:#9aa3bd}
  .s3a-dots span{display:inline-block;width:6px;height:6px;margin:0 2px;border-radius:50%;background:#9aa3bd;animation:s3a 1s infinite}
  .s3a-dots span:nth-child(2){animation-delay:.15s}.s3a-dots span:nth-child(3){animation-delay:.3s}
  @keyframes s3a{0%,80%,100%{opacity:.25}40%{opacity:1}}
  @media (max-width:520px){.s3a-box{right:12px;bottom:76px;height:calc(100vh - 100px)}.s3a-btn{right:12px;bottom:12px}}
  .s3a-wa .s3a-btn{right:calc(2rem + 70px);bottom:calc(2rem + 6px)}.s3a-wa .s3a-box{bottom:calc(2rem + 70px)}
  @media (max-width:520px){.s3a-wa .s3a-btn{right:calc(2rem + 66px)}.s3a-wa .s3a-btn span{display:none}.s3a-wa .s3a-box{right:12px}}
  @media print{.s3a-btn,.s3a-box{display:none!important}}`;
  document.head.insertAdjacentHTML('beforeend', `<style>${css}</style>`);

  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // text → HTML: odkazy (celé adresy, e-maily a cesty webu jako /redukce), tučné **…**, nové řádky
  const fmt = t => esc(t)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(\/[a-z0-9#\-/]*[a-z0-9/])(?=[\s).,;:!?]|$)/gi, '$1<a href="$2">$2</a>')
    .replace(/([\w.+-]+@[\w-]+\.[\w.]+[a-z])/gi, '<a href="mailto:$1">$1</a>')
    .replace(/\n/g, '<br>');

  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 's3a-btn'; btn.innerHTML = '💬 <span>Zeptejte se</span>';
  btn.setAttribute('aria-label', 'Otevřít AI asistenta');
  const box = document.createElement('div');
  box.className = 's3a-box'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'AI asistent sulc3d.cz');
  box.innerHTML = `
    <div class="s3a-head"><div><b>Asistent sulc3d.cz</b><small>AI pomocník · Tomáš odpoví do 24 h</small></div><button type="button" class="s3a-x" aria-label="Zavřít">×</button></div>
    <div class="s3a-log" aria-live="polite"></div>
    <div class="s3a-chips"></div>
    <form class="s3a-form"><textarea rows="1" maxlength="1000" placeholder="Napište dotaz…" aria-label="Zpráva"></textarea><button type="submit">Poslat</button></form>
    <div class="s3a-foot">Odpovídá AI, může se splést – cenu a termín vždy potvrdí Tomáš. <a href="/ochrana-osobnich-udaju">Ochrana údajů</a></div>`;
  document.body.append(btn, box);
  // na stránkách s tlačítkem WhatsApp (vpravo dole) posunout bublinu vedle něj
  if (document.querySelector('.wa-btn')) document.documentElement.classList.add('s3a-wa');
  const log = box.querySelector('.s3a-log'), chips = box.querySelector('.s3a-chips'), form = box.querySelector('form'),
    ta = form.querySelector('textarea'), send = form.querySelector('button');

  function card(a) {
    if (a.type === 'poptavka') return `✓ Poptávka č. <b>${esc(a.no || '')}</b> založena – <a href="${esc(a.link)}" target="_blank" rel="noopener">sledovat zakázku</a>`;
    if (a.type === 'stav') return `Zakázka č. <b>${esc(a.no || '')}</b> – <a href="${esc(a.link)}" target="_blank" rel="noopener">otevřít stránku zakázky</a>`;
    if (a.type === 'predano') return '✓ Dotaz předán Tomášovi, ozve se vám.';
    return '';
  }
  function render() {
    log.innerHTML = `<div class="s3a-m s3a-a">${fmt(HELLO)}</div>` + msgs.map(m =>
      m.role === 'card' ? `<div class="s3a-card">${card(m.action)}</div>` : `<div class="s3a-m ${m.role === 'user' ? 's3a-u' : 's3a-a'}">${fmt(m.content)}</div>`).join('');
    chips.innerHTML = msgs.some(m => m.role === 'user') ? '' : CHIPS.map(c => `<button type="button">${esc(c)}</button>`).join('');
    log.scrollTop = log.scrollHeight;
  }
  let busy = false;
  async function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    busy = true; send.disabled = true;
    msgs.push({ role: 'user', content: text }); save(); render();
    log.insertAdjacentHTML('beforeend', '<div class="s3a-m s3a-a s3a-dots" data-wait><span></span><span></span><span></span></div>');
    log.scrollTop = log.scrollHeight;
    try {
      const history = msgs.filter(m => m.role === 'user' || m.role === 'assistant').slice(-16);
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: history }) });
      const d = await r.json();
      msgs.push({ role: 'assistant', content: d.reply || 'Promiňte, něco se pokazilo. Napište prosím na samot.sulc@seznam.cz.' });
      (d.actions || []).forEach(a => msgs.push({ role: 'card', action: a }));
    } catch {
      msgs.push({ role: 'assistant', content: 'Nepodařilo se spojit. Zkuste to prosím znovu, nebo napište na samot.sulc@seznam.cz.' });
    }
    save(); busy = false; send.disabled = false; render(); ta.focus();
  }
  btn.addEventListener('click', () => { box.classList.toggle('open'); if (box.classList.contains('open')) { render(); ta.focus(); } });
  box.querySelector('.s3a-x').addEventListener('click', () => box.classList.remove('open'));
  chips.addEventListener('click', e => { const b = e.target.closest('button'); if (b) ask(b.textContent); });
  form.addEventListener('submit', e => { e.preventDefault(); const t = ta.value; ta.value = ''; ask(t); });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
})();
