(function () {
  'use strict';

  if (!window.rcmail || window.parent === window || rcmail.env.task !== 'mail') return;

  var allowedOrigins = new Set(rcmail.env.riverchat_session_parent_origins || []);
  var csrfToken = rcmail.env.riverchat_session_csrf_token || '';
  var pickerOrigin = null;
  var parentOrigin = null;
  var maxBytes = 25 * 1024 * 1024;
  var allowedComposeActions = new Set(['compose', 'reply', 'forward', 'draft', 'edit']);

  function isComposeAction() {
    return allowedComposeActions.has(rcmail.env.action || '');
  }

  function openPicker() {
    if (rcmail.env.task !== 'mail' || !isComposeAction() || !parentOrigin) return;
    window.parent.postMessage({ type: 'riverchat:roundcube:filex-picker' }, parentOrigin);
  }

  function reply(task) {
    if (pickerOrigin && allowedOrigins.has(pickerOrigin)) {
      window.parent.postMessage(
        { type: 'riverchat:roundcube:attachment-result', task: task },
        pickerOrigin,
      );
    }
  }

  rcmail.addEventListener('init', function () {
    rcmail.register_command('riverchat-filex-attachment', openPicker, true);
  });

  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest('.filex-attachment');
    if (!button) return;
    event.preventDefault();
    openPicker();
  });

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || !allowedOrigins.has(event.origin) || !event.data) return;
    if (event.data.type === 'riverchat:roundcube:probe') {
      pickerOrigin = event.origin;
      parentOrigin = event.origin;
      window.parent.postMessage(
        { type: 'riverchat:roundcube:compose-state', action: rcmail.env.action || '' },
        parentOrigin,
      );
      return;
    }
    if (event.data.type === 'riverchat:roundcube:filex-picker' && event.origin === parentOrigin) {
      openPicker();
      return;
    }
    if (event.data.type !== 'riverchat:roundcube:attach-bytes') return;
    pickerOrigin = event.origin;
    var name = event.data.name;
    var mimeType = event.data.mimeType;
    var buffer = event.data.bytes;
    if (
      !isComposeAction() ||
      event.origin !== parentOrigin ||
      !csrfToken ||
      typeof name !== 'string' ||
      name.length < 1 ||
      name.length > 255 ||
      /[\\/\x00-\x1f\x7f]/.test(name) ||
      typeof mimeType !== 'string' ||
      mimeType.length > 128 ||
      !(buffer instanceof ArrayBuffer) ||
      buffer.byteLength < 1 ||
      buffer.byteLength > maxBytes
    ) {
      reply('error');
      return;
    }
    var bytes = new Uint8Array(buffer);
    var binary = '';
    for (var offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
    }
    var payload = btoa(binary);
    var form = new FormData();
    var composeId = rcmail.env.compose_id || '';
    if (!composeId || !/^[A-Za-z0-9_-]{1,64}$/.test(composeId)) {
      reply('error');
      return;
    }
    form.append('_id', composeId);
    form.append('_filex_name', name);
    form.append('_filex_mime', mimeType);
    form.append('_filex_data', payload);
    fetch(rcmail.url('plugin.riverchat_filex_attachment', { _id: composeId }), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Roundcube-Request': csrfToken,
        'X-RiverChat-Parent-Origin': parentOrigin,
      },
      body: form,
    })
      .then(function (response) {
        if (!response.ok) throw new Error('attachment upload failed');
        return response.json();
      })
      .then(function (result) {
        if (!result.attachment || !result.attachment.id || !rcmail.add2attachment_list)
          throw new Error('invalid attachment receipt');
        rcmail.add2attachment_list(result.attachment.id, {
          html: result.attachment.html,
          name: result.attachment.name,
          mimetype: result.attachment.mimetype,
          classname: result.attachment.classname,
          complete: true,
        });
        reply('attached');
      })
      .catch(function () {
        reply('error');
      });
  });
})();
