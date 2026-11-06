<?php

/** Creates a native Roundcube session from a one-time RiverChat ticket. */
class riverchat_signin extends rcube_plugin
{
    const REDEEM_URL = 'http://api:33080/api/auth/leaf/email/private/session-tickets/redeem';
    const BRIDGE_STATUS_URL = 'http://api:33080/api/auth/leaf/email/private/session-tickets/redeem/bridge-status';

    public function init()
    {
        $this->load_config();
        $this->add_hook('startup', [$this, 'routeBridgeAction']);
        $this->add_hook('login_failed', [$this, 'reportNativeLoginFailure']);
    }

    /** Distinguish IMAP authentication rejection from an unavailable mail service. */
    public function reportNativeLoginFailure($options)
    {
        if (!array_key_exists('code', $options) || $options['code'] !== null) {
            return $options;
        }

        $storage = rcmail::get_instance()->get_storage();
        if ($storage instanceof rcube_imap && $storage->conn
            && $storage->get_error_code() === rcube_imap_generic::ERROR_NO
        ) {
            header('X-RiverChat-Roundcube-Login: rejected');
        }

        return $options;
    }

    /**
     * Route exact bridge actions before Roundcube's authenticated CSRF check.
     * The sign-in action still requires the configured parent Origin and a one-time signed ticket.
     */
    public function routeBridgeAction($options)
    {
        if (!is_array($options)) {
            return $options;
        }

        $action = rcube_utils::get_input_string('_action', rcube_utils::INPUT_GET);
        if (!in_array($action, ['plugin.riverchat_signin_status', 'plugin.riverchat_signin'], true)) {
            if (isset($_SESSION['riverchat_read_only_scope'])) {
                $this->enforceReadOnly($options, $_SESSION['riverchat_read_only_scope']);
            }
            return $options;
        }

        if (!in_array($options['task'] ?? null, ['login', 'mail'], true)) {
            $this->fail(rcmail::get_instance(), 400, 'route_task_rejected');
        }
        if (($options['action'] ?? null) !== $action) {
            $this->fail(rcmail::get_instance(), 400, 'route_action_mismatch');
        }

        if ($action === 'plugin.riverchat_signin_status') {
            $this->status();
        } elseif ($action === 'plugin.riverchat_signin') {
            $this->signIn();
        }

        return $options;
    }

    /** Readiness probe: never falls through to Roundcube's interactive login form. */
    public function status()
    {
        $this->noStore();
        header('Content-Type: application/json; charset=UTF-8');
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
            http_response_code(405);
            echo json_encode(['ready' => false, 'version' => 1]);
            exit;
        }
        $bridgeKey = $this->decodeBridgeKey((string) getenv('ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY'));
        $challenge = rcube_utils::get_input_string('challenge', rcube_utils::INPUT_GET);
        $ready = function_exists('curl_init')
            && function_exists('openssl_decrypt')
            && function_exists('hash_hkdf')
            && is_string($bridgeKey)
            && is_string($challenge)
            && preg_match('/^[A-Za-z0-9_-]{43}$/D', $challenge)
            && $this->apiBridgeReady($bridgeKey, $challenge);
        http_response_code($ready ? 200 : 503);
        $payload = ['ready' => (bool) $ready, 'version' => 1];
        if ($ready) {
            $hmacKey = $this->deriveBridgeKey($bridgeKey, 'hmac');
            $payload['challenge'] = $challenge;
            $payload['signature'] = hash_hmac(
                'sha256',
                "GET\nriverchat_signin_status\n" . $challenge . "\nready",
                $hmacKey,
            );
        }
        echo json_encode($payload);
        exit;
    }

    public function signIn()
    {
        $rcmail = rcmail::get_instance();
        $this->noStore();
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            $this->fail($rcmail, 403, 'method_rejected');
        }
        if (!$this->validParentOrigin($rcmail)) {
            $this->fail($rcmail, 403, 'origin_rejected');
        }

        $ticket = rcube_utils::get_input_string('ticket', rcube_utils::INPUT_POST);
        if (!is_string($ticket)
            || !preg_match('/^[a-f0-9]{24}\.[A-Za-z0-9_-]{43}(?:\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43})?$/D', $ticket)
        ) {
            $this->fail($rcmail, 400, 'ticket_invalid');
        }

        $credential = $this->redeem($ticket);
        if (!$credential) {
            $this->fail($rcmail, 503, 'ticket_redeem_failed');
        }

        if (!empty($_SESSION['user_id'])) {
            $rcmail->kill_session();
        }

        if (isset($credential['readOnlyScope'])) {
            $this->applyReadOnlyConfig($rcmail);
        }

        $security = $credential['storageSecurity'];
        $host = $security . '://' . $credential['storageHost'] . ':' . $credential['storagePort'];
        if (!$rcmail->login($credential['username'], $credential['password'], $host, false)) {
            $this->fail($rcmail, 503, 'mailbox_login_failed');
        }

        if (isset($credential['readOnlyScope'])) {
            $_SESSION['riverchat_read_only_scope'] = $credential['readOnlyScope'];
        }
        $rcmail->session->remove('temp');
        $rcmail->session->regenerate_id(false);
        $rcmail->session->set_auth_cookie();
        $rcmail->log_login();
        $rcmail->output->redirect(['_task' => 'mail', '_mbox' => 'INBOX'], 0, true);
    }

    private function validParentOrigin($rcmail)
    {
        $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
        $allowed = $rcmail->config->get('riverchat_session_parent_origins', []);
        return is_string($origin) && is_array($allowed) && in_array($origin, $allowed, true);
    }

    private function redeem($ticket)
    {
        if (!function_exists('curl_init') || !function_exists('openssl_decrypt')) {
            return null;
        }

        $bridgeKey = $this->decodeBridgeKey((string) getenv('ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY'));
        if (!is_string($bridgeKey)) {
            return null;
        }

        $curl = curl_init(self::REDEEM_URL);
        if ($curl === false) {
            return null;
        }
        $payload = json_encode(['ticket' => $ticket], JSON_UNESCAPED_SLASHES);
        if (!is_string($payload)) {
            return null;
        }
        $timestamp = (string) time();
        $message = "POST\n/api/auth/leaf/email/private/session-tickets/redeem\n"
            . $timestamp . "\n" . $ticket;
        $signature = hash_hmac('sha256', $message, $this->deriveBridgeKey($bridgeKey, 'hmac'));
        curl_setopt_array($curl, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $payload,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'Accept: application/json',
                'X-Roundcube-Bridge-Timestamp: ' . $timestamp,
                'X-Roundcube-Bridge-Signature: ' . $signature,
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT => 10,
        ]);
        $body = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
        if (!is_string($body) || $status !== 200 || strlen($body) > 8192) {
            return null;
        }

        $envelope = json_decode($body, true);
        if (!is_array($envelope)
            || ($envelope['version'] ?? null) !== 1
            || !isset($envelope['iv'], $envelope['tag'], $envelope['ciphertext'])
            || !is_string($envelope['iv'])
            || !is_string($envelope['tag'])
            || !is_string($envelope['ciphertext'])
        ) {
            return null;
        }
        $iv = $this->decodeBase64Url($envelope['iv']);
        $tag = $this->decodeBase64Url($envelope['tag']);
        $ciphertext = $this->decodeBase64Url($envelope['ciphertext']);
        if (!is_string($iv) || strlen($iv) !== 12 || !is_string($tag) || strlen($tag) !== 16
            || !is_string($ciphertext) || $ciphertext === ''
        ) {
            return null;
        }
        $plaintext = openssl_decrypt(
            $ciphertext,
            'aes-256-gcm',
            $this->deriveBridgeKey($bridgeKey, 'encryption'),
            OPENSSL_RAW_DATA,
            $iv,
            $tag,
        );
        if (!is_string($plaintext)) {
            return null;
        }
        $value = json_decode($plaintext, true);
        if (!is_array($value)
            || !isset($value['emailAddress'], $value['username'], $value['password'], $value['storageHost'], $value['storagePort'], $value['storageSecurity'])
            || !is_string($value['emailAddress'])
            || !filter_var($value['emailAddress'], FILTER_VALIDATE_EMAIL)
            || !is_string($value['username']) || $value['username'] === ''
            || !is_string($value['password']) || $value['password'] === ''
            || !is_string($value['storageHost']) || !preg_match('/^[A-Za-z0-9.-]+$/D', $value['storageHost'])
            || !is_int($value['storagePort']) || $value['storagePort'] < 1 || $value['storagePort'] > 65535
            || !in_array($value['storageSecurity'], ['ssl', 'imaps', 'tls'], true)
        ) {
            return null;
        }
        $ticketParts = explode('.', $ticket);
        if (count($ticketParts) === 4
            && ($value['readOnlyScope'] ?? null) !== $ticketParts[2] . '.' . $ticketParts[3]
        ) {
            return null;
        }
        return $value;
    }

    private function enforceReadOnly($options, $scope)
    {
        $task = $options['task'] ?? null;
        $action = $options['action'] ?? '';
        $rcmail = rcmail::get_instance();
        $this->applyReadOnlyConfig($rcmail);
        if ($task === 'logout') {
            return;
        }
        $this->noStore();
        // Match resolved Roundcube dispatch values; every other task and action is denied.
        $readActions = [
            '', 'index', 'list', 'show', 'preview', 'get', 'headers', 'viewsource',
            'search', 'refresh', 'check-recent', 'getunread', 'pagenav', 'group-expand',
            'keep-alive', 'print',
        ];
        if ($task !== 'mail' || !in_array($action, $readActions, true)) {
            $this->fail($rcmail, 403, 'readonly_action_denied');
        }
        if (!is_string($scope) || !$this->checkReadOnlyScope($scope)) {
            $rcmail->kill_session();
            $this->fail($rcmail, 403, 'readonly_session_denied');
        }

    }

    private function applyReadOnlyConfig($rcmail)
    {
        // Reading, signing in and signing out can otherwise write to the upstream mailbox.
        $rcmail->config->set('mail_read_time', -1, true);
        $rcmail->config->set('mdn_requests', 2, true);
        $rcmail->config->set('create_default_folders', false, true);
        $rcmail->config->set('logout_purge', false, true);
        $rcmail->config->set('logout_expunge', false, true);
    }

    protected function checkReadOnlyScope($scope)
    {
        if (!function_exists('curl_init')
            || !preg_match('/^[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/D', $scope)
        ) {
            return false;
        }
        $curl = curl_init(self::REDEEM_URL . '/read-only-session');
        if ($curl === false) {
            return false;
        }
        curl_setopt_array($curl, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode(['scope' => $scope]),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT => 6,
        ]);
        $body = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
        return $body === '' && $status === 204;
    }

    private function apiBridgeReady($bridgeKey, $challenge)
    {
        $url = self::BRIDGE_STATUS_URL . '?challenge=' . rawurlencode($challenge);
        $timestamp = (string) time();
        $message = "GET\n/api/auth/leaf/email/private/session-tickets/redeem/bridge-status\n"
            . $timestamp . "\n" . $challenge;
        $signature = hash_hmac('sha256', $message, $this->deriveBridgeKey($bridgeKey, 'hmac'));
        $curl = curl_init($url);
        if ($curl === false) {
            return false;
        }
        curl_setopt_array($curl, [
            CURLOPT_HTTPGET => true,
            CURLOPT_HTTPHEADER => [
                'Accept: application/json',
                'X-Roundcube-Bridge-Timestamp: ' . $timestamp,
                'X-Roundcube-Bridge-Signature: ' . $signature,
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT => 5,
        ]);
        $body = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
        if (!is_string($body) || $status !== 200 || strlen($body) > 1024) {
            return false;
        }
        $payload = json_decode($body, true);
        if (!is_array($payload)
            || ($payload['ready'] ?? null) !== true
            || ($payload['version'] ?? null) !== 1
            || ($payload['challenge'] ?? null) !== $challenge
            || !is_string($payload['signature'] ?? null)
            || !preg_match('/^[a-f0-9]{64}$/D', $payload['signature'])
        ) {
            return false;
        }
        $expected = hash_hmac(
            'sha256',
            "GET\n/api/auth/leaf/email/private/session-tickets/redeem/bridge-status\n"
                . $challenge . "\nready",
            $this->deriveBridgeKey($bridgeKey, 'hmac'),
        );
        return hash_equals($expected, $payload['signature']);
    }

    private function deriveBridgeKey($bridgeKey, $purpose)
    {
        return hash_hkdf('sha256', $bridgeKey, 32, 'leaf-email-roundcube-bridge-v1/' . $purpose, '');
    }

    private function decodeBridgeKey($encoded)
    {
        $decoded = $this->decodeBase64Url($encoded);
        return is_string($decoded) && strlen($decoded) === 32 ? $decoded : null;
    }

    private function decodeBase64Url($value)
    {
        if (!is_string($value) || !preg_match('/^[A-Za-z0-9_-]+$/D', $value)) {
            return null;
        }
        $padding = (4 - strlen($value) % 4) % 4;
        $decoded = base64_decode(strtr($value, '-_', '+/') . str_repeat('=', $padding), true);
        if (!is_string($decoded)
            || rtrim(strtr(base64_encode($decoded), '+/', '-_'), '=') !== $value
        ) {
            return null;
        }
        return $decoded;
    }

    private function noStore()
    {
        header('Cache-Control: no-store, no-cache, must-revalidate, private');
        header('Pragma: no-cache');
        header('X-Content-Type-Options: nosniff');
    }

    protected function reportFailure($code)
    {
        error_log('LEAF_EMAIL_SIGNIN_FAILURE code=' . $code);
    }

    protected function fail($rcmail, $status, $code)
    {
        $this->reportFailure($code);
        http_response_code($status);
        header('Content-Type: text/html; charset=UTF-8');
        echo $this->failurePage($rcmail, $code);
        exit;
    }

    protected function failurePage($rcmail, $code)
    {
        $origins = $rcmail->config->get('riverchat_session_parent_origins', []);
        $messages = [];
        $jsonFlags = JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
        $safeCode = json_encode($code, $jsonFlags);
        // Only trusted parents receive diagnostics; an untrusted embedding origin remains log-only.
        if (is_array($origins) && is_string($safeCode)) {
            foreach ($origins as $origin) {
                if (!is_string($origin)) {
                    continue;
                }
                $target = json_encode($origin, $jsonFlags);
                if (is_string($target)) {
                    $messages[] = '<script>parent.postMessage({type:"riverchat:roundcube:signin-failed",code:'
                        . $safeCode . '},' . $target . ');</script>';
                }
            }
        }
        return '<!doctype html><meta charset="utf-8"><title>Email sign-in failed</title>'
            . '<p>Email sign-in could not be completed. Return to LEAF AI Assistant and retry.</p>'
            . implode('', $messages);
    }
}
