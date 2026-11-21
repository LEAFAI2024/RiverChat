function addLoginSettingsLink() {
  if (!document?.body) return;
  const configuration = document.querySelector('a[href$="/configuration"]');
  if (!configuration || document.querySelector('[data-leaf-login-settings]')) return;
  const link = document.createElement('a');
  const path = new URL(configuration.href).pathname;
  link.href = path.replace(/\/configuration$/, '/login-settings');
  link.dataset.leafLoginSettings = 'true';
  link.className = configuration.className;
  link.textContent = document.documentElement.lang.startsWith('zh') ? '登入設定' : 'Login settings';
  configuration.insertAdjacentElement('afterend', link);
}
addLoginSettingsLink();
new MutationObserver(addLoginSettingsLink).observe(document.body, { childList: true, subtree: true });
