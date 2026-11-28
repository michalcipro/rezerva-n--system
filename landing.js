// Bookáček – úvodní stránka: přihlášení (e-mail předá aplikaci na /prihlaseni) a přepínání ukázek.
(function () {
  'use strict';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  /* Přihlášení: e-mail si převezme aplikace na /prihlaseni a rovnou pošle odkaz s kódem. */
  var form = document.querySelector('[data-login]');
  if (form) {
    var input = form.querySelector('input[type="email"]');
    var error = document.getElementById('login-error');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = (input.value || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) {
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      error.hidden = true;
      input.removeAttribute('aria-invalid');
      try {
        sessionStorage.setItem('prihlaseni-email', email);
      } catch (err) {
        /* bez úložiště: na /prihlaseni se e-mail zadá znovu */
      }
      window.location.href = '/prihlaseni';
    });
    input.addEventListener('input', function () {
      if (!error.hidden && EMAIL_RE.test(input.value.trim())) {
        error.hidden = true;
        input.removeAttribute('aria-invalid');
      }
    });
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
    tab.addEventListener('click', function () { select(tab, false); });
    tab.addEventListener('keydown', function (e) {
      var next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); select(next, true); }
    });
  });
  if (tabs.length) {
    var first = tabs.filter(function (t) { return t.getAttribute('aria-selected') === 'true'; })[0] || tabs[0];
    tabs.forEach(function (t) {
      var panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = t !== first;
    });
  }
})();
