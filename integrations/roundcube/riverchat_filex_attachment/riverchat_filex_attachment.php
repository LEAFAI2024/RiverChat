<?php

/** Import a user-selected FileX file into the active Roundcube compose session. */
class riverchat_filex_attachment extends rcube_plugin
{
    const MAX_FILE_BYTES = 26214400;
    const MAX_REQUEST_BYTES = 36000000;

    public function init()
    {
        $this->add_texts('localization/', true);
        $rcmail = rcmail::get_instance();
        if ($rcmail->task !== 'mail') {
            return;
        }

        $rcmail->output->set_env('riverchat_session_csrf_token', $rcmail->get_request_token());
        $this->include_script('riverchat_filex_attachment.js');
        if (in_array($rcmail->action, ['compose', 'reply', 'forward'], true)) {
            $this->add_button([
                'command' => 'riverchat-filex-attachment',
                'type' => 'link',
                'class' => 'filex-attachment',
                'label' => 'attachfromfilex',
                'title' => 'attachfromfilex',
                'innerclass' => 'inner',
                'tabindex' => 2,
            ], 'toolbar');
        }
        $this->register_action(
            'riverchat_filex_attachment',
            [$this, 'attach']
        );
    }

    public function attach()
    {
        $rcmail = rcmail::get_instance();
        $userId = $_SESSION['user_id'] ?? null;
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            $this->respond(405, ['code' => 'METHOD_NOT_ALLOWED']);
            return;
        }
        if (isset($_SERVER['CONTENT_LENGTH']) && (int) $_SERVER['CONTENT_LENGTH'] > self::MAX_REQUEST_BYTES) {
            $this->respond(413, ['code' => 'EMAIL_ATTACHMENT_TOO_LARGE']);
            return;
        }
        if ($rcmail->task !== 'mail' || $rcmail->action !== 'plugin.riverchat_filex_attachment' || empty($userId)
            || empty($rcmail->user->ID) || (string) $userId !== (string) $rcmail->user->ID
            || $rcmail->session->check_auth() !== true
        ) {
            $this->respond(401, ['code' => 'EMAIL_COMPOSE_SESSION_REQUIRED']);
            return;
        }
        $allowed = (array) $rcmail->config->get('riverchat_session_parent_origins', []);
        $parentOrigin = $_SERVER['HTTP_X_RIVERCHAT_PARENT_ORIGIN'] ?? '';
        $requestOrigin = $_SERVER['HTTP_ORIGIN'] ?? '';
        $requestHost = $_SERVER['HTTP_HOST'] ?? '';
        $originParts = is_string($requestOrigin) ? parse_url($requestOrigin) : false;
        $requestHostParts = is_string($requestHost) ? parse_url('//' . $requestHost) : false;
        $hostMatches = is_array($requestHostParts) && isset($requestHostParts['host'], $originParts['host'])
            && strtolower($originParts['host']) === strtolower($requestHostParts['host']);
        $requestPort = is_array($requestHostParts) ? ($requestHostParts['port'] ?? null) : null;
        $originPort = is_array($originParts) ? ($originParts['port'] ?? null) : null;
        $defaultOriginPort = is_array($originParts) ? ($originParts['scheme'] === 'https' ? 443 : 80) : null;
        $portMatches = $requestPort === null
            ? ($originPort === null || $originPort === $defaultOriginPort)
            : ($originPort === $requestPort);
        $sameOrigin = is_array($originParts)
            && isset($originParts['scheme'], $originParts['host'])
            && in_array($originParts['scheme'], ['http', 'https'], true)
            && $hostMatches && $portMatches
            && !isset($originParts['user']) && !isset($originParts['pass'])
            && !isset($originParts['path']) && !isset($originParts['query']) && !isset($originParts['fragment']);
        $csrf = $_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] ?? '';
        $expected = $rcmail->get_request_token();
        if (!is_string($parentOrigin) || !in_array($parentOrigin, $allowed, true) || !$sameOrigin
            || !is_string($csrf) || !is_string($expected) || $expected === '' || !hash_equals($expected, $csrf)
        ) {
            $this->respond(403, ['code' => 'EMAIL_ATTACHMENT_DENIED']);
            return;
        }
        $body = $_POST;
        if (isset($body['_id']) && is_string($body['_id']) && !isset($_GET['_id'])) {
            $_GET['_id'] = $body['_id'];
        }
        if (!is_array($body) || count($body) !== 4
            || !isset($body['_id'], $body['_filex_name'], $body['_filex_mime'], $body['_filex_data'])
            || !is_string($body['_id']) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $body['_id'])
            || !is_string($body['_filex_name']) || !preg_match('/^[^\\\/\x00-\x1f\x7f]{1,255}$/D', $body['_filex_name'])
            || !is_string($body['_filex_mime']) || !preg_match('/^[A-Za-z0-9!#$&^_.+-]{1,64}\/[A-Za-z0-9!#$&^_.+-]{1,64}$/D', $body['_filex_mime'])
            || !is_string($body['_filex_data']) || strlen($body['_filex_data']) > (int) ceil(self::MAX_FILE_BYTES * 4 / 3) + 4
        ) {
            $this->respond(400, ['code' => 'EMAIL_ATTACHMENT_INVALID']);
            return;
        }
        if (empty($_SESSION['compose_data_' . $body['_id']])) {
            $this->respond(409, ['code' => 'EMAIL_COMPOSE_CHANGED']);
            return;
        }
        $compose = $_SESSION['compose_data_' . $body['_id']];
        $activeComposeId = $compose['id'] ?? null;
        $composeMode = $compose['mode'] ?? null;
        if (!is_string($activeComposeId) || $activeComposeId !== $body['_id']
            || !in_array($composeMode, ['none', 'reply', 'forward', 'draft', 'edit'], true)
        ) {
            $this->respond(409, ['code' => 'EMAIL_COMPOSE_CHANGED']);
            return;
        }
        $bytes = base64_decode($body['_filex_data'], true);
        if (!is_string($bytes) || $bytes === '' || strlen($bytes) > self::MAX_FILE_BYTES
            || base64_encode($bytes) !== $body['_filex_data']
        ) {
            $this->respond(400, ['code' => 'EMAIL_ATTACHMENT_INVALID']);
            return;
        }
        try {
            require_once INSTALL_PATH . 'program/actions/mail/attachment_upload.php';
            require_once INSTALL_PATH . 'program/actions/mail/compose.php';
            $_GET['_id'] = $_POST['_id'] = $body['_id'];
            rcmail_action_mail_attachment_upload::init();
            if (rcmail_action_mail_attachment_upload::check_message_size(strlen($bytes), $body['_filex_mime'])) {
                $this->respond(413, ['code' => 'EMAIL_MESSAGE_TOO_LARGE']);
                return;
            }
            $attachment = rcmail_action_mail_compose::save_attachment($bytes, null, $body['_id'], [
                'filename' => $body['_filex_name'],
                'mimetype' => $body['_filex_mime'],
            ]);
            if (!is_array($attachment) || empty($attachment['id']) || empty($attachment['name'])) {
                throw new RuntimeException('Roundcube attachment conversion failed');
            }
            $attachmentName = 'rcmfile' . $attachment['id'];
            $attachmentId = rcube::Q($attachmentName);
            $safeName = rcube::Q($attachment['name']);
            $safeLabel = rcube::Q($rcmail->gettext('delete'));
            $deleteButton = !empty($compose['deleteicon']) && is_file($compose['deleteicon'])
                ? html::img(['src' => $compose['deleteicon'], 'alt' => $safeLabel])
                : (!empty($compose['textbuttons']) ? $safeLabel : '');
            $this->respond(200, ['attachment' => [
                'id' => $attachmentName,
                'name' => $attachment['name'],
                'size' => $attachment['size'],
                'mimetype' => $attachment['mimetype'],
                'classname' => rcube_utils::file2class($attachment['mimetype'], $attachment['name']),
                'complete' => true,
                'html' => '<a href="#load" onclick="return rcmail.command(\'load-attachment\',\'' . $attachmentId . '\',this,event)" class="filename">'
                    . '<span class="attachment-name">' . $safeName . '</span><span class="attachment-size">('
                    . rcmail_action_mail_attachment_upload::show_bytes($attachment['size']) . ')</span></a>'
                    . '<a href="#delete" onclick="return rcmail.command(\'remove-attachment\',\'' . $attachmentId . '\',this,event)" class="delete" title="'
                    . $safeLabel . '" aria-label="' . $safeLabel . ' ' . $safeName . '">' . $deleteButton . '</a>',
            ]]);
            return;
        } catch (Throwable $error) {
            $this->respond(502, ['code' => 'EMAIL_ATTACHMENT_UNAVAILABLE']);
        }
    }

    protected function respond($status, $body)
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store, private');
        header('X-Content-Type-Options: nosniff');
        echo json_encode($body);
        exit;
    }
}
