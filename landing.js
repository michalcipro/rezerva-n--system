// Bookáček – úvodní stránka: přihlášení e-mailem a heslem (Supabase Auth), přihlašovací kód e-mailem a záložky ukázek.
// Adresu a veřejný klíč Supabase dodá /config.js (zapisuje ho scripts/deploy-pages.mjs z app/.env.prod.local).
(function () {
  'use strict';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var AUTH_KEY = 'pohyb.auth.v1'; // stejné úložiště přihlášení jako aplikace (src/api/auth.ts)
  var CODE_KEY = 'prihlaseni-email'; // aplikace na /prihlaseni pošle na tento e-mail kód rovnou
  var cfg = window.BOOKACEK || {};

  var form = document.querySelector('[data-login]');
  if (form) {
    var email = document.getElementById('login-email');
    var pass = document.getElementById('login-heslo');
    var error = document.getElementById('login-error');
    var submit = form.querySelector('[data-submit]');
    var codeBtn = document.querySelector('[data-code]');
    var mail = function () {
      return (email.value || '').trim().toLowerCase();
    };
    var clearError = function () {
      error.hidden = true;
      email.removeAttribute('aria-invalid');
      pass.removeAttribute('aria-invalid');
    };
    var showError = function (text, field) {
      error.textContent = text;
      error.hidden = false;
      if (field) {
        field.setAttribute('aria-invalid', 'true');
        field.focus();
      }
    };
    var busy = function (on) {
      submit.disabled = on;
      submit.textContent = on ? 'Přihlašuji…' : 'Přihlásit se';
    };

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearError();
      var address = mail();
      if (!EMAIL_RE.test(address)) return showError('Zadejte prosím platný e-mail.', email);
      if (!pass.value) return showError('Zadejte prosím heslo.', pass);
      if (!cfg.supabaseUrl || !cfg.anonKey) return showError('Přihlášení teď není dostupné. Zkuste to prosím později.');
      busy(true);
      fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address, password: pass.value })
      })
        .then(function (res) {
          return res
            .json()
            .catch(function () {
              return {};
            })
            .then(function (data) {
              return { status: res.status, data: data || {} };
            });
        })
        .then(function (r) {
          var t = r.data;
          if (r.status === 200 && t.access_token) {
            var expiresAt = t.expires_at ? t.expires_at * 1000 : Date.now() + (t.expires_in || 3600) * 1000;
            localStorage.setItem(
              AUTH_KEY,
              JSON.stringify({
                accessToken: t.access_token,
                refreshToken: t.refresh_token || '',
                expiresAt: expiresAt,
                email: ((t.user && t.user.email) || address).toLowerCase(),
                provider: 'supabase'
              })
            );
            pass.value = '';
            window.location.href = '/prihlaseni';
            return;
          }
          var code = t.error_code || t.error || '';
          busy(false);
          if (r.status === 429) showError('Příliš mnoho pokusů. Zkuste to prosím za chvíli.');
          else if (code === 'email_not_confirmed') showError('E-mail ještě není ověřený. Přihlaste se kódem z e-mailu.');
          else if (r.status === 400) showError('Nesprávný e-mail nebo heslo.', pass);
          else showError('Přihlášení se nepodařilo. Zkuste to prosím znovu.');
        })
        .catch(function () {
          busy(false);
          showError('Nelze se spojit se serverem, nebo prohlížeč nedovolí uložit přihlášení. Zkuste to prosím znovu.');
        });
    });

    // zapomenuté heslo nebo první přihlášení: kód e-mailem v aplikaci (/prihlaseni)
    if (codeBtn) {
      codeBtn.addEventListener('click', function () {
        clearError();
        var address = mail();
        if (address && !EMAIL_RE.test(address)) return showError('Zadejte prosím platný e-mail – pošleme na něj kód.', email);
        try {
          if (address) sessionStorage.setItem(CODE_KEY, address);
        } catch (err) {
          /* bez úložiště: e-mail se zadá na /prihlaseni znovu */
        }
        window.location.href = '/prihlaseni?kod';
      });
    }
  }

  /* Ukázky: záložky podle WAI-ARIA (šipky, Home, End). */
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  var select = function (tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () {
      select(tab, false);
    });
    tab.addEventListener('keydown', function (e) {
      var next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) {
        e.preventDefault();
        select(next, true);
      }
    });
  });
  tabs.forEach(function (t) {
    var panel = document.getElementById(t.getAttribute('aria-controls'));
    if (panel) panel.hidden = t.getAttribute('aria-selected') !== 'true';
  });
})();
