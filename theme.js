(function () {
      const root = document.documentElement;
      const toggle = document.getElementById('themeToggle');
      const storageKey = 'bm_theme_berserk_black';
      function applyTheme(theme) {
        const isLight = theme === 'light';
        root.dataset.theme = isLight ? 'light' : 'dark';
        if (toggle) {
          toggle.setAttribute('aria-pressed', String(isLight));
          toggle.setAttribute('aria-label', isLight ? 'Переключить на тёмную тему' : 'Переключить на светлую тему');
        }
      }
      let savedTheme = 'dark';
      try { savedTheme = localStorage.getItem(storageKey) || 'dark'; } catch (_) {}
      applyTheme(savedTheme);
      toggle?.addEventListener('click', function () {
        const nextTheme = root.dataset.theme === 'light' ? 'dark' : 'light';
        applyTheme(nextTheme);
        try { localStorage.setItem(storageKey, nextTheme); } catch (_) {}
      });
    })();
