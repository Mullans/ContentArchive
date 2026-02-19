'use strict';

// Runs synchronously in <head> to apply saved theme before first paint,
// preventing a flash of the default dark theme on light-mode preference.
(function () {
  const t = localStorage.getItem('caTheme');
  if (t === 'light') document.documentElement.dataset.theme = 'light';
})();
