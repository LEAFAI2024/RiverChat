const messages = {
  en: {
    title: 'Login settings', heading: 'Simultaneous Web browser sign-ins',
    label: 'Maximum browser logins per account',
    help: 'This central account limit combines local and AWS Web browser sign-ins, including phones and tablets. Choose between 1 and 20. Existing logins above a reduced limit remain active until they sign out. Sign out old logins below to free available slots.',
    save: 'Save changes', retry: 'Retry', back: 'Configuration',
    loading: 'Loading login settings…', saving: 'Saving…', saved: 'Login settings saved.',
    loadFailed: 'Login settings could not be loaded. Retry to read the current setting.',
    saveFailed: 'The change could not be confirmed. Retry to read the current setting before saving again.',
    invalid: 'Enter a whole number between 1 and 20.',
    session: 'Your administrator session is no longer available. Sign in again.',
    forbidden: 'Your administrator account does not have permission to manage login settings.',
    sessionsTitle: 'Account devices', accountLabel: 'Account',
    accountHelp: 'Choose a search result to view and sign out its active browser logins.',
    searchTitle: 'Find an account', searchLabel: 'Name or email (at least 2 characters)', search: 'Search',
    chooseAccount: 'Search and choose an account', noAccounts: 'No matching accounts.',
    searchFailed: 'Accounts could not be loaded. Try searching again.',
    showDevices: 'Show devices', noDevices: 'No active device logins.',
    sessionsFailed: 'Device logins could not be loaded. Try again.',
    revoke: 'Sign out this device', revokeFailed: 'Sign-out could not be confirmed. Reload devices before trying again.',
    lastActive: 'Last verification attempt', expires: 'Expires', browser: 'Web browser',
  },
  zh: {
    title: '登入設定', heading: 'Web 瀏覽器同時登入', label: '每個帳號的瀏覽器登入上限',
    help: '此為中央帳號上限，合計本地與 AWS 的 Web 瀏覽器登入，包含電腦、手機及平板。可設定 1 至 20 個。降低上限後，既有登入維持至登出；新登入依新上限檢查。可在下方登出舊登入以釋出名額。',
    save: '儲存變更', retry: '重試', back: '設定',
    loading: '正在讀取登入設定…', saving: '正在儲存…', saved: '登入設定已儲存。',
    loadFailed: '無法讀取登入設定，請重試以取得目前設定。',
    saveFailed: '無法確認變更結果。請先重試讀取目前設定，再重新儲存。',
    invalid: '請輸入 1 至 20 的整數。',
    session: '管理員登入已無法使用，請重新登入。',
    forbidden: '此管理員帳號沒有管理登入設定的權限。',
    sessionsTitle: '帳號設備', accountLabel: '帳號',
    accountHelp: '從搜尋結果選擇帳號，查看並登出其已登入的瀏覽器。',
    searchTitle: '尋找帳號', searchLabel: '姓名或電子郵件（至少 2 個字元）', search: '搜尋',
    chooseAccount: '請搜尋並選擇帳號', noAccounts: '沒有符合的帳號。',
    searchFailed: '無法讀取帳號，請重新搜尋。',
    showDevices: '查看設備', noDevices: '目前沒有有效的設備登入。',
    sessionsFailed: '無法讀取設備登入，請重試。',
    revoke: '登出此設備', revokeFailed: '無法確認登出結果，請重新讀取設備後再試。',
    lastActive: '最後驗證嘗試', expires: '到期時間', browser: 'Web 瀏覽器',
  },
};
let locale = navigator.language;
try { locale = localStorage.getItem('i18nextLng') || locale; } catch { /* Browser storage may be disabled. */ }
const text = locale.startsWith('zh') ? messages.zh : messages.en;
document.documentElement.lang = locale.startsWith('zh') ? 'zh-Hant' : 'en';
document.title = `${text.title} · LEAF Admin`;
for (const element of document.querySelectorAll('[data-message]')) {
  element.textContent = text[element.dataset.message];
}
document.querySelector('#back').textContent = text.back;
const form = document.querySelector('#policy-form');
const input = document.querySelector('#max-devices');
const save = document.querySelector('#save');
const retry = document.querySelector('#retry');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const endpoint = `${location.pathname.replace(/\/$/, '')}/policy`;

function busy(value) {
  input.disabled = value;
  save.disabled = value;
  retry.disabled = value;
}

function failure(message) {
  status.textContent = '';
  error.textContent = message;
  error.hidden = false;
  retry.hidden = false;
  input.disabled = true;
  save.disabled = true;
}

async function readPolicy() {
  const response = await fetch(endpoint, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) {
    const reason = response.status === 401 ? text.session : response.status === 403 ? text.forbidden : text.loadFailed;
    throw new Error(reason);
  }
  const data = await response.json();
  if (!Number.isInteger(data.maxDevices) || data.maxDevices < 1 || data.maxDevices > 20) {
    throw new Error(text.loadFailed);
  }
  return data;
}

async function load() {
  busy(true);
  error.hidden = true;
  status.textContent = text.loading;
  try {
    const data = await readPolicy();
    input.value = String(data.maxDevices);
    status.textContent = '';
    retry.hidden = true;
    busy(false);
  } catch (reason) {
    failure(reason instanceof Error ? reason.message : text.loadFailed);
    retry.disabled = false;
  }
}

input.addEventListener('input', () => {
  input.setCustomValidity('');
  input.removeAttribute('aria-invalid');
  status.textContent = '';
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const maxDevices = Number(input.value);
  if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20) {
    input.setCustomValidity(text.invalid);
    input.setAttribute('aria-invalid', 'true');
    input.reportValidity();
    input.focus();
    return;
  }
  busy(true);
  error.hidden = true;
  status.textContent = text.saving;
  try {
    const response = await fetch(endpoint, {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxDevices }),
    });
    if (!response.ok) throw new Error(text.saveFailed);
    const current = await readPolicy();
    if (current.maxDevices !== maxDevices) throw new Error(text.saveFailed);
    input.value = String(current.maxDevices);
    status.textContent = text.saved;
    busy(false);
  } catch {
    failure(text.saveFailed);
    retry.disabled = false;
  }
});
retry.addEventListener('click', () => void load());
void load();

const sessionsForm = document.querySelector('#sessions-form');
const account = document.querySelector('#account-id');
const loadSessionsButton = document.querySelector('#load-sessions');
const sessionsList = document.querySelector('#sessions-list');
const sessionsStatus = document.querySelector('#sessions-status');
const sessionsError = document.querySelector('#sessions-error');
const sessionsEndpoint = endpoint.replace(/\/policy$/, '/sessions');
let loadedAccount;

async function showSessions(userId) {
  const response = await fetch(`${sessionsEndpoint}?riverUserId=${encodeURIComponent(userId)}`, {
    credentials: 'same-origin', cache: 'no-store',
  });
  if (!response.ok) throw new Error(text.sessionsFailed);
  const data = await response.json();
  if (!Array.isArray(data.sessions)) throw new Error(text.sessionsFailed);
  if (account.value.trim() !== userId) return;
  sessionsList.replaceChildren();
  for (const session of data.sessions) {
    const item = document.createElement('li');
    const details = document.createElement('p');
    details.textContent = `${text.browser}. ${text.lastActive} ${new Date(session.lastAttemptAt).toLocaleString()}. ${text.expires} ${new Date(session.expiresAt).toLocaleString()}.`;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text.revoke;
    button.addEventListener('click', async () => {
      if (loadedAccount !== userId) return;
      button.disabled = true;
      sessionsError.hidden = true;
      try {
        const result = await fetch(`${sessionsEndpoint}/${encodeURIComponent(session.id)}`, {
          method: 'DELETE', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ riverUserId: userId }),
        });
        if (!result.ok) throw new Error(text.revokeFailed);
        await showSessions(userId);
      } catch {
        sessionsError.textContent = text.revokeFailed;
        sessionsError.hidden = false;
      }
    });
    item.append(details, button);
    sessionsList.append(item);
  }
  loadedAccount = userId;
  sessionsStatus.textContent = data.sessions.length === 0 ? text.noDevices : '';
}

account.addEventListener('input', () => {
  loadedAccount = undefined;
  sessionsList.replaceChildren();
  sessionsStatus.textContent = '';
  sessionsError.hidden = true;
});

const userSearchForm = document.querySelector('#user-search-form');
const searchInput = document.querySelector('#account-search');
const searchButton = document.querySelector('#search-users');
const searchStatus = document.querySelector('#search-status');
const searchError = document.querySelector('#search-error');
userSearchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (!query) { searchInput.focus(); return; }
  searchButton.disabled = true;
  searchError.hidden = true;
  searchStatus.textContent = text.loading;
  loadedAccount = undefined;
  sessionsList.replaceChildren();
  sessionsStatus.textContent = '';
  sessionsError.hidden = true;
  account.replaceChildren(new Option(text.chooseAccount, ''));
  try {
    const response = await fetch(`${sessionsEndpoint.replace(/\/sessions$/, '/users')}?q=${encodeURIComponent(query)}`, {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!response.ok) throw new Error(text.searchFailed);
    const data = await response.json();
    if (!Array.isArray(data.users)) throw new Error(text.searchFailed);
    for (const user of data.users) account.append(new Option(`${user.name} (${user.email})`, user.id));
    searchStatus.textContent = data.users.length === 0 ? text.noAccounts : '';
    if (data.users.length > 0) account.focus();
  } catch {
    searchStatus.textContent = '';
    searchError.textContent = text.searchFailed;
    searchError.hidden = false;
  } finally { searchButton.disabled = false; }
});
sessionsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const userId = account.value.trim();
  if (!userId) { account.focus(); return; }
  loadSessionsButton.disabled = true;
  sessionsError.hidden = true;
  sessionsStatus.textContent = text.loading;
  loadedAccount = undefined;
  sessionsList.replaceChildren();
  try { await showSessions(userId); } catch {
    sessionsStatus.textContent = '';
    sessionsError.textContent = text.sessionsFailed;
    sessionsError.hidden = false;
  } finally { loadSessionsButton.disabled = false; }
});
