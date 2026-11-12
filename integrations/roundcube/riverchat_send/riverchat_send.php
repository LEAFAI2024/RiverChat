<?php

/** One-use authorized SMTP dispatch for RiverChat private Email. */
class riverchat_send extends rcube_plugin
{
    const REDEEM_PATH = '/api/auth/leaf/email/private/send/redeem';
    const MIME_MAX_BYTES = 120000;
    const INPUT_MAX_BYTES = 162048;

    public function init()
    {
        $this->register_action('plugin.riverchat_send', [$this, 'send']);
    }

    public function send()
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
        $ticket = $_SERVER['HTTP_X_RIVERCHAT_SEND_GRANT'] ?? '';
        $cookie = $_SERVER['HTTP_COOKIE'] ?? '';
        if (!is_string($csrf) || !is_string($expected) || $expected === '' || !hash_equals($expected, $csrf)
            || !is_string($ticket) || !preg_match('/^[A-Za-z0-9_-]{44,2048}$/D', $ticket)
            || !is_string($cookie) || $cookie === '' || strlen($cookie) > 16384 || preg_match('/[\r\n]/', $cookie)
        ) {
            $this->respond(403, ['code' => 'EMAIL_SEND_DENIED']);
            return;
        }
        $input = $this->readInput();
        $body = is_string($input) && strlen($input) <= self::INPUT_MAX_BYTES ? json_decode($input, true) : null;
        $actualKeys = is_array($body) ? array_keys($body) : [];
        $expectedKeys = ['mime', 'operationId', 'from', 'recipients'];
        sort($actualKeys);
        sort($expectedKeys);
        $encoded = $actualKeys === $expectedKeys ? ($body['mime'] ?? null) : null;
        $operationId = is_array($body) ? ($body['operationId'] ?? null) : null;
        $from = is_array($body) ? ($body['from'] ?? null) : null;
        $recipients = is_array($body) ? ($body['recipients'] ?? null) : null;
        $mime = is_string($encoded) ? base64_decode($encoded, true) : false;
        $messageId = is_string($mime) && is_string($operationId)
            ? $this->operationMessageId($mime, $operationId) : null;
        if (!is_string($mime) || $mime === '' || strlen($mime) > self::MIME_MAX_BYTES
            || base64_encode($mime) !== $encoded
            || !is_string($operationId) || !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/D', $operationId)
            || !is_string($from) || !$this->validAddress($from)
            || !is_array($recipients) || count($recipients) < 1 || count($recipients) > 150
            || !$this->validRecipients($recipients)
            || !is_string($messageId)
            || $this->hasBccHeader($mime)
            || !$this->matchesMimeEnvelope($mime, $from, $recipients)
        ) {
            $this->respond(400, ['code' => 'EMAIL_SEND_INVALID']);
            return;
        }

        try {
            // Connect before consuming the one-use grant. No SMTP DATA is sent here.
            $rcmail->smtp_init(true);
            if (!is_object($rcmail->smtp)) {
                $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
                return;
            }
            $mimeHash = hash('sha256', $mime);
            $sessionHash = hash('sha256', $cookie);
            $envelopeHash = hash('sha256', json_encode([$from, $recipients], JSON_UNESCAPED_SLASHES));
            if (!$this->authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operationId, $envelopeHash)) {
                $this->respond(403, ['code' => 'EMAIL_SEND_DENIED']);
                return;
            }

            [$headers, $messageBody] = explode("\r\n\r\n", $mime, 2);
            // rcube_smtp adds one CRLF between its headers and body arguments. Retain the
            // other CRLF here so DATA preserves the approved MIME header/body separator.
            $accepted = $rcmail->smtp->send_mail($from, $recipients, $headers . "\r\n", $messageBody);
            if ($accepted !== true) {
                $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
                return;
            }

            // SMTP acceptance is not enough for the chat receipt. Save the exact approved MIME
            // to Roundcube's configured Sent folder, then verify the saved message and its IMAP
            // identifiers before returning a linkable reference. Never retry SMTP here.
            $sentFolder = $rcmail->config->get('sent_mbox');
            $storage = $rcmail->get_storage();
            if (!is_string($sentFolder) || $sentFolder === '' || !is_object($storage)) {
                $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
                return;
            }
            $savedUid = $storage->save_message($sentFolder, $mime, '', false, ['SEEN']);
            if ($savedUid === true) {
                // Some IMAP servers do not return APPENDUID. The operation-specific Message-ID
                // is unique; accept a searched UID only when exactly one Sent message matches.
                $matches = $storage->search($sentFolder, 'HEADER Message-ID ' . $messageId, 'UTF-8');
                $uids = is_object($matches) && method_exists($matches, 'get') ? $matches->get() : [];
                $savedUid = is_array($uids) && count($uids) === 1 ? $uids[0] : false;
            }
            if ((!is_string($savedUid) && !is_int($savedUid))
                || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $savedUid)
                || (float) $savedUid > 4294967295
            ) {
                $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
                return;
            }
            $uid = (string) $savedUid;
            $folderData = $storage->folder_data($sentFolder);
            $uidValidity = is_array($folderData) ? ($folderData['UIDVALIDITY'] ?? null) : null;
            $savedHeaders = $storage->get_message_headers($uid, $sentFolder, true);
            if ((!is_string($uidValidity) && !is_int($uidValidity))
                || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $uidValidity)
                || (float) $uidValidity > 4294967295
                || !is_object($savedHeaders)
                || !isset($savedHeaders->messageID)
                || !$this->sameMessageId((string) $savedHeaders->messageID, $messageId)
            ) {
                $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
                return;
            }
            $this->respond(200, [
                'accepted' => true,
                'sent' => [
                    'folder' => $sentFolder,
                    'uid' => $uid,
                    'uidValidity' => (string) $uidValidity,
                ],
            ]);
        } catch (Throwable $error) {
            $this->respond(502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']);
        }
    }

    private function validAddress($value)
    {
        return is_string($value) && strlen($value) <= 254 && filter_var($value, FILTER_VALIDATE_EMAIL)
            && !preg_match('/[^\x21-\x7e]/', $value);
    }

    private function validRecipients($recipients)
    {
        if (count(array_unique($recipients, SORT_STRING)) !== count($recipients)) return false;
        foreach ($recipients as $recipient) {
            if (!$this->validAddress($recipient)) return false;
        }
        return true;
    }

    private function operationMessageId($mime, $operationId)
    {
        $header = explode("\r\n\r\n", $mime, 2);
        if (count($header) !== 2 || preg_match_all(
            '/^Message-ID: <([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}@([A-Za-z0-9.-]{1,253}))>\r?$/m',
            $header[0], $matches
        ) !== 1) return null;
        $messageIdParts = explode('@', $matches[1][0], 2);
        if (count($messageIdParts) !== 2 || strcasecmp($messageIdParts[0], $operationId) !== 0) return null;
        return $matches[1][0];
    }

    private function sameMessageId($actual, $expected)
    {
        $actual = trim($actual);
        if (strlen($actual) >= 2 && $actual[0] === '<' && substr($actual, -1) === '>') {
            $actual = substr($actual, 1, -1);
        }
        $actualParts = explode('@', $actual, 2);
        $expectedParts = explode('@', $expected, 2);
        return count($actualParts) === 2 && count($expectedParts) === 2
            && $actualParts[0] === $expectedParts[0]
            && strcasecmp($actualParts[1], $expectedParts[1]) === 0;
    }

    private function hasBccHeader($mime)
    {
        $header = explode("\r\n\r\n", $mime, 2);
        return count($header) !== 2 || preg_match('/^Bcc\s*:/mi', $header[0]) === 1;
    }

    private function matchesMimeEnvelope($mime, $from, $recipients)
    {
        $parts = explode("\r\n\r\n", $mime, 2);
        if (count($parts) !== 2 || preg_match_all('/^(From|To|Cc|Bcc):[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/mi', $parts[0], $headers) === false) {
            return false;
        }
        $fromHeaders = [];
        $visible = [];
        foreach ($headers[0] as $header) {
            if (stripos($header, 'From:') === 0) $fromHeaders[] = trim(substr($header, 5));
            if (preg_match('/^(To|Cc|Bcc):/i', $header)) {
                $value = preg_replace('/^(To|Cc|Bcc):/i', '', $header);
                foreach (explode(',', str_replace("\r\n ", ' ', $value)) as $address) {
                    $address = trim($address);
                    if ($address !== '') $visible[] = strtolower($address);
                }
            }
        }
        $expected = array_map('strtolower', $recipients);
        sort($expected);
        sort($visible);
        return count($fromHeaders) === 1 && strcasecmp($fromHeaders[0], $from) === 0
            && count(array_unique($visible)) === count($visible)
            && count(array_diff($visible, $expected)) === 0;
    }

    protected function authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operationId, $envelopeHash)
    {
        $url = $rcmail->config->get('riverchat_send_bridge_url');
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
        $payload = json_encode([
            'grant' => $ticket,
            'mimeHash' => $mimeHash,
            'sessionHash' => $sessionHash,
            'operationId' => $operationId,
            'envelopeHash' => $envelopeHash,
        ]);
        if (!is_string($payload)) return false;
        $time = (string) time();
        $key = hash_hkdf('sha256', $key, 32, 'leaf-email-send-bridge-v1/hmac', '');
        $signature = hash_hmac('sha256', "POST\n" . self::REDEEM_PATH . "\n" . $time . "\n" . $ticket
            . "\n" . $mimeHash . "\n" . $sessionHash . "\n" . $operationId . "\n" . $envelopeHash, $key);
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
