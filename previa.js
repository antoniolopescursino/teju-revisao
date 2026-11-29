(function () { var m = document.getElementById('m');
  function fim(t) { m.textContent = t; }
  window.painelStore.ready.then(function () { return window.painelStore.importAll({ dados: window.__DADOS_PREVIA }, 'substituir'); })
    .then(function () { try { localStorage.removeItem('teju-connect-demo-v2'); localStorage.setItem('teju-previa-carregar', '1'); } catch (e) {} fim('Pronto. Abrindo a Central…'); setTimeout(function () { location.href = 'app.html#central'; }, 600); },
      function (e) { fim('Não consegui preparar a prévia neste navegador: ' + (e && e.message || e) + '. Use o Chrome ou o Safari atualizados.'); }); })();
