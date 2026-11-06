(function () {
  'use strict';

  if (!window.rcmail || window.parent === window) {
    return;
  }

  var rcmail = window.rcmail;
  var storageKey = 'riverchat.roundcube.logout.pending';
  var allowedOrigins = new Set(rcmail.env.riverchat_session_parent_origins || []);
  var parentOrigin = null;
  var requestedLogout = null;
  var activeUsername = rcmail.env.riverchat_session_username || null;
  var sessionChannel =
    typeof BroadcastChannel === 'function'
      ? new BroadcastChannel('riverchat.roundcube.session')
      : null;

  function postToParent(message, origin) {
    if (origin && allowedOrigins.has(origin)) {
      window.parent.postMessage(message, origin);
    }
  }

  function parsePending() {
    try {
      var pending = JSON.parse(window.sessionStorage.getItem(storageKey) || 'null');
      return pending && typeof pending.nonce === 'string' && typeof pending.origin === 'string'
        ? pending
        : null;
    } catch (_error) {
      return null;
    }
  }

  function hasUnsavedCompose() {
    return (
      rcmail.env.task === 'mail' &&
      rcmail.env.action === 'compose' &&
      !rcmail.env.server_error &&
      typeof rcmail.compose_field_hash === 'function' &&
      rcmail.cmp_hash !== rcmail.compose_field_hash()
    );
  }

  function logout(nonce, origin, discardChanges) {
    window.sessionStorage.setItem(storageKey, JSON.stringify({ nonce: nonce, origin: origin }));
    if (discardChanges) {
      rcmail.compose_skip_unsavedcheck = true;
    }
    rcmail.command('logout');
  }

  if (sessionChannel) {
    sessionChannel.onmessage = function (event) {
      if (!event.data || event.data.type !== 'identity') {
        return;
      }
      if (event.data.username !== activeUsername) {
        postToParent({ type: 'riverchat:roundcube:session-changed' }, parentOrigin);
      }
    };
    sessionChannel.postMessage({
      type: 'identity',
      username: rcmail.env.task === 'mail' ? activeUsername : null,
    });
  }

  var pending = parsePending();
  if (pending && allowedOrigins.has(pending.origin)) {
    if (rcmail.env.task === 'login') {
      window.sessionStorage.removeItem(storageKey);
      postToParent(
        { type: 'riverchat:roundcube:logout-complete', nonce: pending.nonce },
        pending.origin,
      );
    } else if (rcmail.env.task !== 'logout') {
      window.sessionStorage.removeItem(storageKey);
      postToParent(
        { type: 'riverchat:roundcube:logout-failed', nonce: pending.nonce },
        pending.origin,
      );
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || !allowedOrigins.has(event.origin)) {
      return;
    }

    if (event.data && event.data.type === 'riverchat:roundcube:probe') {
      parentOrigin = event.origin;
      var logoutButton = document.querySelector('#taskmenu .logout');
      if (logoutButton) {
        logoutButton.style.setProperty('display', 'none', 'important');
      }
      postToParent(
        {
          type: 'riverchat:roundcube:ready',
          task: rcmail.env.task || '',
          username: rcmail.env.riverchat_session_username || null,
        },
        parentOrigin,
      );
      return;
    }

    if (!event.data || typeof event.data.type !== 'string') {
      return;
    }

    parentOrigin = event.origin;
    if (
      event.data.type === 'riverchat:roundcube:logout-confirm' &&
      requestedLogout &&
      event.data.nonce === requestedLogout.nonce &&
      event.origin === requestedLogout.origin
    ) {
      var confirmed = requestedLogout;
      requestedLogout = null;
      logout(confirmed.nonce, confirmed.origin, true);
      return;
    }

    if (
      event.data.type !== 'riverchat:roundcube:logout' ||
      typeof event.data.nonce !== 'string' ||
      !/^[a-zA-Z0-9-]{16,128}$/.test(event.data.nonce)
    ) {
      return;
    }

    if (rcmail.env.task === 'login') {
      postToParent(
        { type: 'riverchat:roundcube:logout-complete', nonce: event.data.nonce },
        parentOrigin,
      );
      return;
    }

    if (hasUnsavedCompose()) {
      requestedLogout = { nonce: event.data.nonce, origin: parentOrigin };
      postToParent(
        { type: 'riverchat:roundcube:logout-confirmation-required', nonce: event.data.nonce },
        parentOrigin,
      );
      return;
    }

    logout(event.data.nonce, parentOrigin, false);
  });
})();
