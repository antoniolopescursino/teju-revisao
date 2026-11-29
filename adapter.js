/* Painel do Assessor — camada de dados independente.
 * Substitui o banco do Claude (window.claude.use('db')) por:
 *  - cópia local neste navegador (IndexedDB), para abrir na hora e funcionar sem internet;
 *  - se você entrar na sua conta, tudo sincroniza com o seu banco próprio (Supabase, região São Paulo),
 *    protegido por login: cada usuário só vê os próprios dados.
 * Mesma interface que o painel já usa: collection(c).onSnapshot/add, doc(p).get/set/update/delete.
 */
(function () {
  'use strict';
  var CLOUD = { tarefas: 1, leads: 1, carteira: 1, corp: 1, integracao: 1, jogo: 1, xp: 1, carreira: 1 };
  /* V66.1: aportes, parabens e auditoria só sobem para a nuvem depois da migração 002 (config: colecoesV661: true). Sem ela continuam só neste aparelho, como na V66. */
  if (window.PAINEL_CONFIG && window.PAINEL_CONFIG.colecoesV661 === true) { CLOUD.aportes = 1; CLOUD.parabens = 1; CLOUD.auditoria = 1; }
  var DBN = 'painel-assessor', ST = 'docs';
  var cache = {}, subs = {}, idb = null;

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function rid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function split(path) { var i = String(path).indexOf('/'); return [path.slice(0, i), path.slice(i + 1)]; }

  /* ---------- IndexedDB (com fallback em memória) ---------- */
  function openIdb() {
    return new Promise(function (res) {
      try {
        var r = indexedDB.open(DBN, 1);
        r.onupgradeneeded = function () { r.result.createObjectStore(ST); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function idbTx(mode, fn) {
    if (!idb) return Promise.resolve();
    return new Promise(function (res) {
      try {
        var tx = idb.transaction(ST, mode), st = tx.objectStore(ST), out = fn(st);
        tx.oncomplete = function () { res(out && out.result); };
        tx.onerror = tx.onabort = function () { res(); };
      } catch (e) { res(); }
    });
  }
  function loadAll() {
    if (!idb) return Promise.resolve();
    return new Promise(function (res) {
      try {
        var tx = idb.transaction(ST, 'readonly'), c = tx.objectStore(ST).openCursor();
        c.onsuccess = function () {
          var cur = c.result; if (!cur) return;
          var p = split(cur.key); (cache[p[0]] = cache[p[0]] || {})[p[1]] = cur.value; cur.continue();
        };
        tx.oncomplete = function () { res(); }; tx.onerror = function () { res(); };
      } catch (e) { res(); }
    });
  }

  /* ---------- núcleo ---------- */
  function snap(col) {
    var m = cache[col] || {};
    return { docs: Object.keys(m).map(function (id) { var d = m[id]; return { id: id, data: function () { return clone(d); } }; }) };
  }
  var emitT = {};
  function emit(col) {
    if (emitT[col]) return;
    emitT[col] = setTimeout(function () {
      emitT[col] = null;
      (subs[col] || []).forEach(function (cb) { try { cb(snap(col)); } catch (e) { console.error(e); } });
    }, 0);
  }
  function put(col, id, data, fromCloud) {
    (cache[col] = cache[col] || {})[id] = data;
    idbTx('readwrite', function (st) { return st.put(data, col + '/' + id); });
    emit(col);
    if (!fromCloud && CLOUD[col]) cloud.push(col, id, data);
  }
  function del(col, id, fromCloud) {
    if (cache[col]) delete cache[col][id];
    idbTx('readwrite', function (st) { return st.delete(col + '/' + id); });
    emit(col);
    if (!fromCloud && CLOUD[col]) cloud.remove(col, id);
  }

  var ready = openIdb().then(function (d) { idb = d; return loadAll(); });

  var api = {
    collection: function (col) {
      return {
        onSnapshot: function (cb) {
          (subs[col] = subs[col] || []).push(cb);
          ready.then(function () { try { cb(snap(col)); } catch (e) { console.error(e); } });
          return function () { subs[col] = (subs[col] || []).filter(function (x) { return x !== cb; }); };
        },
        add: function (o) { var id = rid(); return ready.then(function () { put(col, id, clone(o)); return { id: id }; }); },
        doc: function (id) { return api.doc(col + '/' + id); }
      };
    },
    doc: function (path) {
      var p = split(path), col = p[0], id = p[1];
      return {
        id: id,
        get: function () { return ready.then(function () { var d = cache[col] && cache[col][id]; return { id: id, exists: d !== undefined, data: function () { return clone(d); } }; }); },
        set: function (o) { return ready.then(function () { put(col, id, clone(o)); }); },
        update: function (o) {
          return ready.then(function () {
            var n = Object.assign({}, (cache[col] && cache[col][id]) || {});
            Object.keys(o || {}).forEach(function (k) { var v = o[k]; if (v && typeof v === 'object' && v.__delete__) delete n[k]; else n[k] = clone(v); });
            put(col, id, n);
          });
        },
        delete: function () { return ready.then(function () { del(col, id); }); }
      };
    }
  };

  /* ---------- nuvem (Supabase) ---------- */
  /* Gravações que ainda não foram confirmadas pela nuvem ficam marcadas aqui (só a chave col/id e a operação).
     Enquanto estiver pendente, a cópia da nuvem não sobrescreve a cópia local; o envio é refeito até confirmar. */
  function classificaErro(e) { var m = String((e && (e.message || e)) || ''), c = String((e && e.code) || ''), st = e && e.status, x = { msg: m.slice(0, 120), em: new Date().toISOString() };
    if ((typeof TypeError !== 'undefined' && e instanceof TypeError) || /failed to fetch|networkerror|network|load failed|rede/i.test(m)) x.tipo = 'rede';
    else if (st === 401 || /^PGRST30/.test(c) || /jwt|token.*expir|sess/i.test(m)) x.tipo = 'sessao';
    else if (st === 403 || c === '42501' || /row-level security|permission denied|permiss/i.test(m)) x.tipo = 'permissao'; else x.tipo = 'outro'; return x; }
  var PEND_K = 'pa-nuvem-pend';
  function pendLe() { try { return JSON.parse(localStorage.getItem(PEND_K) || '{}') || {}; } catch (e) { return {}; } }
  var pend = pendLe();
  function pendGrava() { try { localStorage.setItem(PEND_K, JSON.stringify(pend)); } catch (e) {} }
  var cloud = {
    sb: null, user: null, listeners: [],
    enabled: function () { var c = window.PAINEL_CONFIG || {}; return !!(c.supabaseUrl && c.supabaseAnonKey && window.supabase && /^(https:\/\/[a-z0-9-]+\.supabase\.co|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[a-z0-9-]+)?)\/?$/.test(c.supabaseUrl)); },   // V70.4: modelo sem valores = só neste aparelho (não quebra)
    init: function () {
      if (!cloud.enabled()) return Promise.resolve(null);
      var c = window.PAINEL_CONFIG;
      cloud.sb = window.supabase.createClient(c.supabaseUrl, c.supabaseAnonKey, { auth: { persistSession: true, detectSessionInUrl: true } });
      cloud.sb.auth.onAuthStateChange(function (_e, s) {
        var u = s && s.user; var changed = (u && u.id) !== (cloud.user && cloud.user.id); cloud.user = u || null;
        if (changed && u) cloud.pull();
        cloud.listeners.forEach(function (f) { try { f(cloud.user); } catch (e) {} });
      });
      return cloud.sb.auth.getSession().then(function (r) { cloud.user = r.data.session ? r.data.session.user : null; if (cloud.user) cloud.pull(); return cloud.user; });
    },
    pull: function () {
      if (!cloud.sb || !cloud.user) return Promise.resolve();
      return ready.then(function () {
        return cloud.sb.from('docs').select('col,id,data').in('col', Object.keys(CLOUD)).then(function (r) {
          if (r.error) { console.warn('nuvem', r.error); return; }
          var seen = {};
          (r.data || []).forEach(function (row) { var k = row.col + '/' + row.id, loc = cache[row.col] && cache[row.col][row.id]; seen[k] = 1;
            if (pend[k] === 'd' && loc === undefined) return;        // exclusão local ainda não confirmada
            if (pend[k] === 'u' && loc !== undefined) return;        // alteração local ainda não confirmada vence a cópia antiga
            if (pend[k] === 'u') { delete pend[k]; pendGrava(); }    // a cópia local se perdeu: fica a da nuvem
            put(row.col, row.id, row.data, true); });
          // o que só existe aqui sobe para a nuvem
          Object.keys(CLOUD).forEach(function (col) { Object.keys(cache[col] || {}).forEach(function (id) { var k = col + '/' + id; if (!seen[k] && !pend[k]) cloud.push(col, id, cache[col][id]); }); });
          cloud.reenvia();
          if (!cloud.ch) {
            cloud.ch = cloud.sb.channel('docs-' + cloud.user.id)
              .on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'user_id=eq.' + cloud.user.id }, function (ev) {
                var row = ev.new && ev.new.col ? ev.new : ev.old; if (!row || !CLOUD[row.col]) return;
                if (pend[row.col + '/' + row.id]) return; // alteração local ainda não confirmada vence o eco antigo
                if (ev.eventType === 'DELETE') del(row.col, row.id, true); else put(row.col, row.id, ev.new.data, true);
              }).subscribe();
          }
        });
      });
    },
    q: {}, qT: null, falhas: 0, enviando: false,
    marca: function (col, id, op) { pend[col + '/' + id] = op; pendGrava(); },
    push: function (col, id, data) {
      if (!cloud.sb || !cloud.user) return; // sem login: nada a sincronizar (ao entrar, a nuvem prevalece como antes)
      cloud.marca(col, id, 'u');
      cloud.q[col + '/' + id] = 'u'; cloud.agenda(400);
    },
    remove: function (col, id) {
      if (!cloud.sb || !cloud.user) return;
      cloud.marca(col, id, 'd');
      cloud.q[col + '/' + id] = 'd'; cloud.agenda(400);
    },
    agenda: function (ms) { if (cloud.qT) return; cloud.qT = setTimeout(cloud.envia, ms); },
    reenvia: function () { Object.keys(pend).forEach(function (k) { cloud.q[k] = pend[k]; }); if (Object.keys(cloud.q).length) cloud.agenda(50); },
    envia: function () {
      cloud.qT = null;
      if (!cloud.sb || !cloud.user || cloud.enviando) { if (cloud.enviando) cloud.agenda(500); return; }
      var ks = Object.keys(cloud.q); if (!ks.length) return;
      var lote = cloud.q; cloud.q = {}; cloud.enviando = true;
      var ups = [], dels = [];
      ks.forEach(function (k) { var p = split(k); if (lote[k] === 'd') dels.push(p); else { var d = cache[p[0]] && cache[p[0]][p[1]]; if (d === undefined) dels.push(p); else ups.push({ user_id: cloud.user.id, col: p[0], id: p[1], data: d }); } });
      var ops = [];
      if (ups.length) ops.push(Promise.resolve(cloud.sb.from('docs').upsert(ups)).then(function (r) { return { ks: ups.map(function (u) { return u.col + '/' + u.id; }), ok: !r.error, er: r.error ? Object.assign({ status: r.status }, r.error, { message: r.error.message }) : null }; }, function (e) { return { ks: ups.map(function (u) { return u.col + '/' + u.id; }), ok: false, er: e }; }));
      dels.forEach(function (p) { ops.push(Promise.resolve(cloud.sb.from('docs').delete().match({ user_id: cloud.user.id, col: p[0], id: p[1] })).then(function (r) { return { ks: [p[0] + '/' + p[1]], ok: !r.error, er: r.error }; }, function (e) { return { ks: [p[0] + '/' + p[1]], ok: false, er: e }; })); });
      Promise.all(ops).then(function (res) {
        cloud.enviando = false; var ruim = false;
        res.forEach(function (r) {
          r.ks.forEach(function (k) {
            if (r.ok) { if (!cloud.q[k] && pend[k] === lote[k]) delete pend[k]; }  // confirmado (e não mudou de novo enquanto ia)
            else { ruim = true; if (!cloud.q[k]) cloud.q[k] = pend[k] || lote[k]; }
          });
          if (!r.ok) console.warn('nuvem', r.er);
        });
        pendGrava();
        // V71: motivo da última falha, para a tela dizer o que ficou só no aparelho (sem conexão, sessão expirada, sem permissão)
        var er = res.filter(function (r) { return !r.ok; }).map(function (r) { return r.er; })[0]; cloud.ultimoErro = res.some(function (r) { return !r.ok; }) ? classificaErro(er) : null;
        try { window.dispatchEvent(new Event('teju-nuvem')); } catch (e) {}
        if (ruim) { cloud.falhas++; cloud.agenda(Math.min(60000, 2000 * Math.pow(2, Math.min(5, cloud.falhas - 1)))); }
        else { cloud.falhas = 0; if (Object.keys(cloud.q).length) cloud.agenda(50); }
      });
    },
    pendentes: function () { return Object.keys(pend).length; }
  };

  /* ---------- exportar / importar backup ---------- */
  function exportAll() { return ready.then(function () { return { app: 'painel-assessor', versao: 1, exportadoEm: new Date().toISOString(), dados: clone(cache) }; }); }
  function importAll(obj, modo) {
    var dados = obj && (obj.dados || obj);
    if (!dados || typeof dados !== 'object') return Promise.reject(new Error('Arquivo de backup inválido.'));
    return ready.then(function () {
      /* V70: gravação em lotes, numa transação por lote, e só resolve depois de gravado no aparelho
         (antes: uma transação por documento, sem esperar; bases grandes perdiam documentos se a página fosse fechada). */
      var n = 0, ops = [], cols = {};
      Object.keys(dados).forEach(function (col) {
        if (!/^[A-Za-z0-9_-]+$/.test(col)) return;
        var m = dados[col] || {}; cache[col] = cache[col] || {}; cols[col] = 1;
        if (modo === 'substituir') Object.keys(cache[col]).forEach(function (id) { if (!(id in m)) { delete cache[col][id]; ops.push(['d', col + '/' + id]); if (CLOUD[col]) cloud.remove(col, id); } });
        Object.keys(m).forEach(function (id) { cache[col][id] = m[id]; ops.push(['p', col + '/' + id, m[id]]); if (CLOUD[col]) cloud.push(col, id, m[id]); n++; });
      });
      Object.keys(cols).forEach(emit);
      var LOTE = 2000, falhas = 0;
      function lote(i) { if (i >= ops.length) return Promise.resolve();
        var parte = ops.slice(i, i + LOTE);
        return new Promise(function (res) { if (!idb) return res();
          try { var tx = idb.transaction(ST, 'readwrite'), st = tx.objectStore(ST); parte.forEach(function (o) { if (o[0] === 'p') st.put(o[2], o[1]); else st.delete(o[1]); });
            tx.oncomplete = function () { res(); }; tx.onerror = tx.onabort = function () { falhas += parte.length; res(); }; } catch (e) { falhas += parte.length; res(); } })
          .then(function () { return lote(i + LOTE); }); }
      return lote(0).then(function () { if (falhas) throw new Error('Importação incompleta: ' + falhas + ' documentos não foram gravados neste aparelho.'); return n; });
    });
  }

  /* V70.2: ao sair da conta, apaga a cópia local deste aparelho (dados, histórico da TejIA, trilha e simulações) */
  function limparAparelho() { Object.keys(cache).forEach(function (k) { delete cache[k]; });
    try { Object.keys(localStorage).filter(function (k) { return /^(tejia\.|teju-|tj-|tjdemo-|pa-)/.test(k); }).forEach(function (k) { localStorage.removeItem(k); }); } catch (e) {}
    return idbTx('readwrite', function (st) { return st.clear(); }); }
  window.painelStore = { api: api, ready: ready, cache: cache, put: put, del: del, cloud: cloud, exportAll: exportAll, importAll: importAll, CLOUD: CLOUD, limparAparelho: limparAparelho };
  /* V70.3 — independência do Claude: com backend próprio configurado (PAINEL_CONFIG.backend), 'sample' (TejIA) e 'mcp' (Pipefy, Microsoft 365)
   * passam a ser atendidos pelo gateway do servidor, com o MESMO contrato que o Claude oferece. Sem backend: null (a TejIA avisa que não está disponível). */
  function sessao() { var c = cloud; if (!c || !c.sb) return Promise.resolve(null); return c.sb.auth.getSession().then(function (r) { return r.data.session ? r.data.session.access_token : null; }); }
  function independente(name) { var C = window.PAINEL_CONFIG || {}, T = window.TEJU, G = T && T.connectors && T.connectors.gatewayCliente; if (!C.backend || !G) return null;
    var chama = G.criaCliente({ base: C.backend, org: C.orgId || null, sessao: function () { return (window.painelStore && window.painelStore.sessao ? window.painelStore.sessao : sessao)(); } });
    return name === 'sample' ? G.criaSample(chama) : name === 'mcp' ? G.criaMcp(chama) : null; }
  window.claude = { use: function (name) { return name === 'db' ? ready.then(function () { return api; }) : Promise.resolve(independente(name)); } };
  cloud.init().catch(function (e) { console.warn('nuvem', e); });
  window.addEventListener('online', function () { cloud.falhas = 0; cloud.reenvia(); });
})();

/* V70.4 — Acesso restrito (homologação): com PAINEL_CONFIG.exigirLogin, nada do painel aparece sem sessão válida no Supabase.
 * Cadastro público fica desligado no projeto; só entram usuários criados pelo administrador. Estilos via CSSOM (CSP sem inline). */
(function () {
  'use strict';
  var C = window.PAINEL_CONFIG || {}; if (!C.exigirLogin) return;
  var css = new CSSStyleSheet(); css.replaceSync('#acesso{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:#16181c;color:#f1ece4;font:15px system-ui,sans-serif;padding:16px}'
    + '#acesso form{display:flex;flex-direction:column;gap:10px;width:min(360px,100%)}#acesso h1{font-size:20px;margin:0 0 4px;color:#c8895a}#acesso input,#acesso button{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid #3a3d44;background:#1f2228;color:inherit}'
    + '#acesso button{background:#a86a3d;border:0;color:#fff;cursor:pointer}#acesso button[type=submit]{background:#2a2d33;border:1px solid #3a3d44}#acesso p{margin:0;font-size:13px;opacity:.8}#acesso .erro{color:#ff9b8a;opacity:1}body.trancado>*:not(#acesso){visibility:hidden}');
  document.adoptedStyleSheets = document.adoptedStyleSheets.concat([css]);
  function el(t, a, x) { var e = document.createElement(t); Object.keys(a || {}).forEach(function (k) { e.setAttribute(k, a[k]); }); if (x) e.textContent = x; return e; }
  var box = el('div', { id: 'acesso', role: 'dialog', 'aria-label': 'Entrar' }), f = el('form', { autocomplete: 'on' });
  f.appendChild(el('h1', {}, 'TEJU · homologação')); f.appendChild(el('p', {}, 'Ambiente de testes com dados fictícios. Acesso só para usuários autorizados.'));
  var em = el('input', { type: 'email', name: 'email', autocomplete: 'username', required: '', 'aria-label': 'E-mail', placeholder: 'e-mail' }), pw = el('input', { type: 'password', name: 'senha', autocomplete: 'current-password', required: '', 'aria-label': 'Senha', placeholder: 'senha' });
  var bt = el('button', { type: 'submit' }, 'Entrar com senha'), lk = el('button', { type: 'button' }, 'Receber link de acesso por e-mail'), msg = el('p', { 'aria-live': 'polite' });
  pw.required = false; f.appendChild(em); f.appendChild(lk); f.appendChild(el('p', {}, 'ou, se você tiver senha:')); f.appendChild(pw); f.appendChild(bt); f.appendChild(msg); box.appendChild(f);
  // V70.4 — acesso sem senha: link de uso único enviado ao e-mail de um usuário JÁ cadastrado pelo administrador (cadastro público desligado)
  lk.addEventListener('click', function () { var c = window.painelStore && window.painelStore.cloud; var e = em.value.trim(); if (!c || !c.sb || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { msg.className = 'erro'; msg.textContent = 'Informe o seu e-mail.'; return; }
    lk.disabled = true; msg.className = ''; msg.textContent = 'Enviando…';
    c.sb.auth.signInWithOtp({ email: e, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } }).then(function (r) { lk.disabled = false;
      msg.className = r.error ? 'erro' : ''; msg.textContent = r.error ? (/rate|seconds/i.test(r.error.message) ? 'Aguarde um minuto e tente de novo.' : 'Não foi possível enviar o link para este e-mail.') : 'Pronto: abra o link que chegou no seu e-mail neste aparelho.'; }); });
  function tranca() { if (!box.parentNode) document.body.appendChild(box); document.body.classList.add('trancado'); }
  function libera() { document.body.classList.remove('trancado'); if (box.parentNode) box.remove(); }
  function confere() { var S = window.painelStore, c = S && S.cloud; if (!c || !c.sb) { tranca(); msg.textContent = 'Servidor não configurado.'; return; } c.sb.auth.getSession().then(function (r) { r.data.session ? libera() : tranca(); }); }
  f.addEventListener('submit', function (ev) { ev.preventDefault(); var c = window.painelStore && window.painelStore.cloud; if (!c || !c.sb) return; if (!pw.value) { msg.className = 'erro'; msg.textContent = 'Digite a senha ou use o link por e-mail.'; return; } bt.disabled = true; msg.className = ''; msg.textContent = 'Entrando…';
    c.sb.auth.signInWithPassword({ email: em.value.trim(), password: pw.value }).then(function (r) { pw.value = ''; bt.disabled = false; if (r.error) { msg.className = 'erro'; msg.textContent = 'Não entrou: e-mail ou senha inválidos.'; return; } libera(); location.reload(); }); });
  document.addEventListener('DOMContentLoaded', function () { tranca(); var S = window.painelStore; (S && S.cloud && S.cloud.sb ? Promise.resolve() : new Promise(function (ok) { setTimeout(ok, 800); })).then(confere);
    setInterval(function () { var c = window.painelStore && window.painelStore.cloud; if (c && c.sb) c.sb.auth.getSession().then(function (r) { if (!r.data.session) tranca(); }); }, 60000); });
})();
