<?php

/** Draft writes require a one-use authorization redeemed by the trusted bridge. */
class riverchat_draft extends rcube_plugin
{
    const REDEEM_PATH = '/api/auth/leaf/email/private/drafts/redeem';
    const MIME_MAX_BYTES = 120000;
    const INPUT_MAX_BYTES = 160064;

    public function init()
    {
        $this->register_action('plugin.riverchat_draft_create', [$this, 'createDraft']);
        $this->register_action('plugin.riverchat_draft_update', [$this, 'updateDraft']);
    }

    public function createDraft()
    {
        $this->writeDraft('create');
    }

    public function updateDraft()
    {
        $this->writeDraft('update');
    }

    private function writeDraft($operation)
    {
        $rcmail = rcmail::get_instance();
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            $this->respond(405, ['code' => 'METHOD_NOT_ALLOWED']);
            return;
        }
        $userId = $_SESSION['user_id'] ?? null;
        if ($rcmail->task !== 'mail' || empty($userId) || empty($rcmail->user->ID)
            || (string) $userId !== (string) $rcmail->user->ID
            || $rcmail->session->check_auth() !== true
        ) {
            $this->respond(401, ['code' => 'EMAIL_SESSION_REQUIRED']);
            return;
        }
        $csrf = $_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] ?? '';
        $expected = $rcmail->get_request_token();
        $ticket = $_SERVER['HTTP_X_RIVERCHAT_DRAFT_GRANT'] ?? '';
        $cookie = $_SERVER['HTTP_COOKIE'] ?? '';
        if (!is_string($csrf) || !is_string($expected) || $expected === '' || !hash_equals($expected, $csrf)
            || !is_string($ticket) || !preg_match('/^[A-Za-z0-9_-]{44,2048}$/D', $ticket)
            || !is_string($cookie) || $cookie === '' || strlen($cookie) > 8192 || preg_match('/[\r\n]/', $cookie)
        ) {
            $this->respond(403, ['code' => 'EMAIL_DRAFT_DENIED']);
            return;
        }
        $input = $this->readInput();
        $body = is_string($input) && strlen($input) <= self::INPUT_MAX_BYTES ? json_decode($input, true) : null;
        $expectedKeys = $operation === 'create'
            ? ['mime', 'operationId']
            : ['mime', 'operationId', 'previous'];
        $actualKeys = is_array($body) ? array_keys($body) : [];
        sort($expectedKeys);
        sort($actualKeys);
        $encoded = $actualKeys === $expectedKeys ? ($body['mime'] ?? null) : null;
        $operationId = is_array($body) ? ($body['operationId'] ?? null) : null;
        $previous = is_array($body) ? ($body['previous'] ?? null) : null;
        $mime = is_string($encoded) ? base64_decode($encoded, true) : false;
        if (!is_string($mime) || $mime === '' || strlen($mime) > self::MIME_MAX_BYTES || base64_encode($mime) !== $encoded
            || !is_string($operationId) || !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/D', $operationId)
            || !$this->matchesOperationMessageId($mime, $operationId)
            || ($operation === 'create' ? $previous !== null : !$this->validDraftIdentity($previous))
        ) {
            $this->respond(400, ['code' => 'EMAIL_DRAFT_INVALID']);
            return;
        }
        try {
            $folder = $rcmail->config->get('drafts_mbox');
            $storage = $rcmail->get_storage();
            if (!is_string($folder) || $folder === '' || !$storage->check_connection()
                || empty($storage->conn) || !$storage->folder_exists($folder)
            ) throw new RuntimeException('Draft folder unavailable');
            $before = $this->uidValidity($storage, $folder);
            if ($operation === 'update') {
                // UID EXPUNGE is required so replacement cannot purge unrelated deleted mail.
                if (!$storage->get_capability('UIDPLUS')) {
                    $this->respond(409, ['code' => 'EMAIL_DRAFT_UPDATE_UNSUPPORTED']);
                    return;
                }
                if ((string) $previous['uidValidity'] !== $before
                    || !$this->messageExists($storage, $folder, $previous['uid'])) {
                    $this->respond(409, ['code' => 'EMAIL_DRAFT_CONFLICT']);
                    return;
                }
            }
            $recover = !$storage->get_capability('UIDPLUS');
            $messageId = $recover ? $this->draftMessageId($mime) : null;
            if ($recover && count($this->searchDraft($storage, $folder, $messageId)) !== 0) {
                throw new RuntimeException('Draft identity already exists');
            }
            $expectedHash = hash('sha256', $mime);
            if (!$this->authorizeBridge(
                $rcmail, $ticket, hash('sha256', $mime), hash('sha256', $cookie), $operation, $previous
            )) {
                $this->respond(403, ['code' => 'EMAIL_DRAFT_DENIED']);
                return;
            }
            $uid = $storage->save_message($folder, $mime, '', false, ['DRAFT']);
            if ($uid === true && $recover) {
                $matches = $this->searchDraft($storage, $folder, $messageId);
                if (count($matches) !== 1) throw new RuntimeException('Draft outcome uncertain');
                $candidate = $matches[0];
                $raw = $storage->conn->handlePartBody($folder, $candidate, true, '', null, false, null, false, self::MIME_MAX_BYTES + 1);
                if (!is_string($raw) || strlen($raw) > self::MIME_MAX_BYTES
                    || !hash_equals($expectedHash, hash('sha256', $raw))
                ) throw new RuntimeException('Draft outcome uncertain');
                $uid = $candidate;
            }
            if ((!is_int($uid) && !is_string($uid)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $uid)
                || (float) $uid > 4294967295 || $before !== $this->uidValidity($storage, $folder)
            ) throw new RuntimeException('Draft outcome uncertain');
            if ($operation === 'update') {
                if ((int) $uid === $previous['uid']
                    || !$this->messageExists($storage, $folder, $previous['uid'])
                    || $storage->delete_message([(string) $previous['uid']], $folder) !== true
                    || $before !== $this->uidValidity($storage, $folder)
                    || $this->messageExists($storage, $folder, $previous['uid'])) {
                    throw new RuntimeException('Draft replacement outcome uncertain');
                }
            }
            $this->respond(200, ['uid' => (int) $uid, 'uidValidity' => (int) $before]);
        } catch (Throwable $error) {
            $this->respond(502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']);
        }
    }

    private function draftMessageId($mime)
    {
        $header = explode("\r\n\r\n", $mime, 2);
        if (count($header) !== 2 || preg_match_all(
            '/^Message-ID: <([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}@riverchat\.invalid)>\r?$/m',
            $header[0], $matches
        ) !== 1) throw new RuntimeException('Draft identity invalid');
        return '<' . $matches[1][0] . '>';
    }

    private function searchDraft($storage, $folder, $messageId)
    {
        $result = $storage->conn->search($folder, 'HEADER Message-ID "' . $messageId . '"', true);
        if (!is_object($result) || !method_exists($result, 'is_error') || $result->is_error()
            || !method_exists($result, 'get') || !is_array($uids = $result->get()) || count($uids) > 1
        ) throw new RuntimeException('Draft search unavailable');
        foreach ($uids as $uid) {
            if ((!is_string($uid) && !is_int($uid)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $uid)
                || (float) $uid > 4294967295) throw new RuntimeException('Draft search invalid');
        }
        return array_values($uids);
    }

    private function messageExists($storage, $folder, $uid)
    {
        $result = $storage->conn->search($folder, 'UID ' . (string) $uid, true);
        if (!is_object($result) || !method_exists($result, 'is_error') || $result->is_error()
            || !method_exists($result, 'get') || !is_array($uids = $result->get())) {
            throw new RuntimeException('Draft identity unavailable');
        }
        foreach ($uids as $found) {
            if ((!is_string($found) && !is_int($found)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $found)
                || (float) $found > 4294967295) {
                throw new RuntimeException('Draft identity invalid');
            }
        }
        return count($uids) === 1 && (string) $uids[0] === (string) $uid;
    }

    private function validDraftIdentity($value)
    {
        if (!is_array($value) || count($value) !== 2) return false;
        $keys = array_keys($value);
        sort($keys);
        return $keys === ['uid', 'uidValidity']
            && is_int($value['uid']) && $value['uid'] > 0 && $value['uid'] <= 4294967295
            && is_int($value['uidValidity']) && $value['uidValidity'] > 0 && $value['uidValidity'] <= 4294967295;
    }

    private function matchesOperationMessageId($mime, $operationId)
    {
        $messageId = $this->draftMessageId($mime);
        return $messageId === '<' . $operationId . '@riverchat.invalid>';
    }

    private function uidValidity($storage, $folder)
    {
        $status = $storage->conn->status($folder, ['UIDVALIDITY']);
        $value = $status['UIDVALIDITY'] ?? null;
        if ((!is_int($value) && !is_string($value)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $value)
            || (float) $value > 4294967295) throw new RuntimeException('Draft identity unavailable');
        return (string) $value;
    }

    protected function authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operation, $previous)
    {
        $url = $rcmail->config->get('riverchat_draft_bridge_url');
        $parts = is_string($url) ? parse_url($url) : false;
        if (!is_array($parts) || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])
            || ($parts['path'] ?? '') !== self::REDEEM_PATH || isset($parts['user']) || isset($parts['pass'])
            || isset($parts['query']) || isset($parts['fragment']) || !function_exists('curl_init')
        ) return false;
        $encodedKey = getenv('ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY');
        if (!is_string($encodedKey) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $encodedKey)) return false;
        $key = base64_decode(strtr($encodedKey, '-_', '+/') . '=', true);
        if (!is_string($key) || strlen($key) !== 32
            || rtrim(strtr(base64_encode($key), '+/', '-_'), '=') !== $encodedKey) return false;
        $bridgeBody = [
            'grant' => $ticket,
            'mimeHash' => $mimeHash,
            'sessionHash' => $sessionHash,
            'operation' => $operation,
        ];
        if ($previous !== null) $bridgeBody['previous'] = $previous;
        $payload = json_encode($bridgeBody);
        if (!is_string($payload)) return false;
        $time = (string) time();
        $key = hash_hkdf('sha256', $key, 32, 'leaf-email-draft-bridge-v1/hmac', '');
        $previousBinding = $previous === null ? '-' : $previous['uid'] . ':' . $previous['uidValidity'];
        $signature = hash_hmac('sha256', "POST\n" . self::REDEEM_PATH . "\n" . $time . "\n" . $ticket
            . "\n" . $mimeHash . "\n" . $sessionHash . "\n" . $operation . "\n" . $previousBinding, $key);
        $curl = curl_init($url);
        if ($curl === false) return false;
        curl_setopt_array($curl, [
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => $payload,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json',
                'X-Roundcube-Bridge-Timestamp: ' . $time, 'X-Roundcube-Bridge-Signature: ' . $signature],
            CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_WRITEFUNCTION => static function ($handle, $data) { return 0; },
            CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 10,
        ]);
        $result = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
        return ($result === true || $result === '') && $status === 204;
    }

    protected function readInput() { return file_get_contents('php://input', false, null, 0, self::INPUT_MAX_BYTES + 1); }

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
