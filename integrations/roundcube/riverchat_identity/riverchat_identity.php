<?php

/** Reports only the identity of an authenticated Roundcube session. */
class riverchat_identity extends rcube_plugin
{
    const EMAIL_PAGE_SIZE = 50;
    const EMAIL_BODY_MAX_BYTES = 16384;
    const EMAIL_BATCH_SIZE = 10;
    const EMAIL_BATCH_BODY_MAX_BYTES = 1024;
    // Reserve room for the RiverChat response envelope and transport metadata.
    const EMAIL_RESPONSE_MAX_BYTES = 983040;
    const EMAIL_ATTACHMENT_LIMIT = 20;
    const EMAIL_MIME_PART_LIMIT = 256;
    const EMAIL_BODY_FETCH_LIMIT = 16;

    public function init()
    {
        $this->register_action('plugin.riverchat_identity', [$this, 'identity']);
        $this->register_action('plugin.riverchat_read_token', [$this, 'readToken']);
        $this->register_action('plugin.riverchat_email_read', [$this, 'readEmail']);
    }

    /** Read-only first operation; the caller still needs RiverChat owner authorization. */
    public function readEmail()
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
        $supplied = $_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] ?? null;
        $expected = $rcmail->get_request_token();
        if (!is_string($supplied) || !is_string($expected) || $expected === ''
            || !hash_equals($expected, $supplied)
        ) {
            $this->respond(403, ['code' => 'EMAIL_REQUEST_TOKEN_INVALID']);
            return;
        }
        $input = $this->readInput();
        $request = is_string($input) && strlen($input) <= 1024 ? json_decode($input, true) : null;
        if (!is_array($request) || !isset($request['operation']) || !is_string($request['operation'])) {
            $this->respond(400, ['code' => 'EMAIL_REQUEST_INVALID']);
            return;
        }
        $shapeValid = false;
        if ($request['operation'] === 'folders') {
            $shapeValid = count($request) === 1;
        } elseif ($request['operation'] === 'list') {
            $shapeValid = count($request) === 2 && isset($request['folder']) && is_string($request['folder']);
        } elseif ($request['operation'] === 'search') {
            $shapeValid = isset($request['folder']) && is_string($request['folder'])
                && !array_diff(array_keys($request), ['operation', 'folder', 'query', 'since', 'before', 'includeSourceIdentity'])
                && (!array_key_exists('query', $request) || is_string($request['query']))
                && (!array_key_exists('includeSourceIdentity', $request) || $request['includeSourceIdentity'] === true)
                && (isset($request['query']) || isset($request['since']) || isset($request['before']));
        } elseif ($request['operation'] === 'read_many') {
            $shapeValid = !array_diff(array_keys($request), ['operation', 'folder', 'uids', 'bodyMaxBytes', 'uidValidity'])
                && isset($request['folder'], $request['uids'], $request['uidValidity']) && is_string($request['folder'])
                && is_array($request['uids']) && array_is_list($request['uids'])
                && count($request['uids']) > 0 && count($request['uids']) <= self::EMAIL_BATCH_SIZE
                && (!array_key_exists('bodyMaxBytes', $request) || (is_int($request['bodyMaxBytes'])
                    && $request['bodyMaxBytes'] > 0 && $request['bodyMaxBytes'] <= self::EMAIL_BATCH_BODY_MAX_BYTES))
                && is_string($request['uidValidity'])
                && preg_match('/^[1-9][0-9]{0,9}$/D', $request['uidValidity'])
                && (float) $request['uidValidity'] <= 4294967295;
            if ($shapeValid) {
                foreach ($request['uids'] as $uid) {
                    if (!is_string($uid) || !preg_match('/^[1-9][0-9]{0,9}$/D', $uid)
                        || (float) $uid > 4294967295) $shapeValid = false;
                }
                if (count(array_unique($request['uids'], SORT_REGULAR)) !== count($request['uids'])) $shapeValid = false;
            }
        } elseif (in_array($request['operation'], ['read', 'source'], true)) {
            $sourceRead = $request['operation'] === 'source';
            $hasUidValidity = array_key_exists('uidValidity', $request);
            $validityRequired = $sourceRead;
            $shapeValid = count($request) === 3 + (int) $hasUidValidity
                && (!$validityRequired || $hasUidValidity)
                && (!$hasUidValidity || (is_string($request['uidValidity'] ?? null)
                    && preg_match('/^[1-9][0-9]{0,9}$/D', $request['uidValidity'])
                    && (float) $request['uidValidity'] <= 4294967295))
                && isset($request['folder'], $request['uid'])
                && is_string($request['folder']) && is_string($request['uid'])
                && preg_match('/^[1-9][0-9]{0,9}$/D', $request['uid']);
        }
        if (!$shapeValid) {
            $this->respond(400, ['code' => 'EMAIL_REQUEST_INVALID']);
            return;
        }
        try {
            $storage = $rcmail->get_storage();
            if (!$storage->check_connection() || empty($storage->conn)) {
                throw new RuntimeException('IMAP unavailable');
            }
            // Unlike list_folders(), listMailboxes() returns false on an IMAP failure.
            $folders = $this->mailFolders($storage);
            if ($request['operation'] === 'folders' && count($request) === 1) {
                $this->respond(200, ['folders' => $folders]);
                return;
            }
            if (in_array($request['operation'], ['list', 'search', 'read', 'read_many', 'source'], true)) {
                $folder = $request['folder'] ?? null;
                if (!is_string($folder) || !in_array($folder, $folders, true)) {
                    throw new InvalidArgumentException('EMAIL_FOLDER_INVALID');
                }
                if ($request['operation'] === 'list' && count($request) === 2) {
                    $headers = $storage->list_messages($folder, 1, 'date', 'DESC', self::EMAIL_PAGE_SIZE);
                    $this->respond(200, [
                        'messages' => $this->serializeHeaders($headers),
                        'page' => 1,
                        'limit' => self::EMAIL_PAGE_SIZE,
                    ]);
                    return;
                }
                if ($request['operation'] === 'search') {
                    $criteria = [];
                    foreach (['since' => 'SINCE', 'before' => 'BEFORE'] as $field => $operator) {
                        if (!array_key_exists($field, $request)) continue;
                        $date = is_string($request[$field])
                            ? DateTimeImmutable::createFromFormat('!Y-m-d', $request[$field]) : false;
                        if (!$date || !preg_match('/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/D', $request[$field])
                            || $date->format('Y-m-d') !== $request[$field]) {
                            throw new InvalidArgumentException('EMAIL_QUERY_INVALID');
                        }
                        $criteria[] = $operator . ' ' . $date->format('d-M-Y');
                    }
                    if (isset($request['since'], $request['before']) && $request['since'] >= $request['before'])
                        throw new InvalidArgumentException('EMAIL_QUERY_INVALID');
                    if (array_key_exists('query', $request)) {
                        $query = trim($request['query']);
                        if ($query === '' || strlen($query) > 256 || !preg_match('//u', $query)
                            || preg_match('/[\x00-\x1f\x7f]/', $query))
                            throw new InvalidArgumentException('EMAIL_QUERY_INVALID');
                        $quoted = $this->quoteImapSearch($query);
                        $criteria[] = '(OR SUBJECT ' . $quoted . ' OR FROM ' . $quoted . ' BODY ' . $quoted . ')';
                    }
                    $uidValidity = ($request['includeSourceIdentity'] ?? false) === true
                        ? $this->sourceUidValidity($storage, $folder)
                        : null;
                    $result = $storage->search(
                        $folder,
                        implode(' ', $criteria),
                        'UTF-8',
                        'date'
                    );
                    if (!is_object($result) || !method_exists($result, 'count')) {
                        throw new RuntimeException('IMAP search unavailable');
                    }
                    $headers = $storage->list_messages($folder, 1, 'date', 'DESC', self::EMAIL_PAGE_SIZE);
                    $payload = [
                        'messages' => $this->serializeHeaders($headers),
                        'truncated' => $result->count() > self::EMAIL_PAGE_SIZE,
                    ];
                    if ($uidValidity !== null) {
                        if ($uidValidity !== $this->sourceUidValidity($storage, $folder)) {
                            throw new RuntimeException('IMAP folder identity changed');
                        }
                        $payload['uidValidity'] = $uidValidity;
                    }
                    $this->respond(200, $payload);
                    return;
                }
                if ($request['operation'] === 'read_many') {
                    $uidValidity = $this->sourceUidValidity($storage, $folder);
                    if ($request['uidValidity'] !== $uidValidity) {
                        $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                        return;
                    }
                    $messages = [];
                    foreach ($request['uids'] as $uid) {
                        try {
                            $messages[] = $this->readMessage(
                                $folder,
                                $uid,
                                $request['bodyMaxBytes'] ?? self::EMAIL_BATCH_BODY_MAX_BYTES,
                                false,
                                true
                            );
                        } catch (InvalidArgumentException $error) {
                            if ($error->getMessage() === 'EMAIL_MESSAGE_NOT_FOUND'
                                && $uidValidity !== $this->sourceUidValidity($storage, $folder)) {
                                $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                                return;
                            }
                            throw $error;
                        }
                    }
                    if ($uidValidity !== $this->sourceUidValidity($storage, $folder)) {
                        $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                        return;
                    }
                    $payload = $this->fitBatchResponse([
                        'messages' => $messages,
                        'uidValidity' => $uidValidity,
                    ]);
                    if ($payload === null) {
                        $this->respond(502, ['code' => 'EMAIL_RESPONSE_TOO_LARGE']);
                        return;
                    }
                    $this->respond(200, $payload);
                    return;
                }
                if (in_array($request['operation'], ['read', 'source'], true)) {
                    $uidValidity = isset($request['uidValidity'])
                        ? $this->sourceUidValidity($storage, $folder)
                        : null;
                    if ($uidValidity !== null && $uidValidity !== $request['uidValidity']) {
                        $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                        return;
                    }
                    try {
                        $payload = $this->readMessage(
                            $folder,
                            $request['uid'],
                            self::EMAIL_BODY_MAX_BYTES,
                            $request['operation'] === 'source'
                        );
                    } catch (Throwable $error) {
                        $messageUnavailable = $error instanceof RuntimeException
                            && $error->getMessage() === 'IMAP message unavailable';
                        $messageNotFound = $error instanceof InvalidArgumentException
                            && $error->getMessage() === 'EMAIL_MESSAGE_NOT_FOUND';
                        if (($messageNotFound || $messageUnavailable)
                            && $uidValidity !== null
                            && $uidValidity !== $this->sourceUidValidity($storage, $folder)) {
                            $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                            return;
                        }
                        throw $error;
                    }
                    if ($uidValidity !== null && $uidValidity !== $this->sourceUidValidity($storage, $folder)) {
                        $this->respond(409, ['code' => 'EMAIL_SOURCE_STALE']);
                        return;
                    }
                    if ($uidValidity !== null) {
                        $payload['uidValidity'] = $uidValidity;
                    }
                    $this->respond(200, $payload);
                    return;
                }
            }
            $this->respond(400, ['code' => 'EMAIL_REQUEST_INVALID']);
        } catch (Throwable $error) {
            if ($error instanceof InvalidArgumentException) {
                $this->respond(400, ['code' => $error->getMessage()]);
                return;
            }
            $this->respond(502, ['code' => 'EMAIL_READ_FAILED']);
        }
    }

    protected function readMessage($folder, $uid, $bodyMaxBytes, $includeMessageId = false, $compact = false): array
    {
        $message = new rcube_message($uid, $folder);
        if (!is_object($message->headers)) throw new InvalidArgumentException('EMAIL_MESSAGE_NOT_FOUND');
        $header = $this->serializeHeader($message->headers);
        if ($header['uid'] !== $uid) throw new InvalidArgumentException('EMAIL_MESSAGE_NOT_FOUND');
        [$body, $bodyTruncated, $bodyUnavailable] = $this->messageBody($message, $bodyMaxBytes);
        if ($compact) {
            return [
                'message' => [
                    'uid' => $header['uid'],
                    'subject' => $this->safeText($header['subject'], 256),
                    'from' => $this->safeText($header['from'], 256),
                    'date' => $this->safeText($header['date'], 128),
                ],
                'body' => $body,
                'bodyTruncated' => $bodyTruncated,
                'bodyUnavailable' => $bodyUnavailable,
                'attachmentsOmitted' => true,
            ];
        }
        [$attachments, $attachmentsTruncated] = $this->messageAttachments($message);
        $payload = [
            'message' => $header, 'body' => $body, 'bodyTruncated' => $bodyTruncated,
            'bodyUnavailable' => $bodyUnavailable, 'attachments' => $attachments,
            'attachmentsTruncated' => $attachmentsTruncated,
        ];
        $messageId = $message->headers->messageID ?? null;
        if ($includeMessageId && is_string($messageId) && strlen($messageId) <= 254
            && preg_match('/^<[A-Za-z0-9.!#$%&\x27*+\-\/=?^_`{|}~]+@[A-Za-z0-9.-]+>$/D', $messageId)) {
            $payload['messageId'] = $messageId;
        }
        return $payload;
    }

    private function sourceUidValidity($storage, $folder): string
    {
        $status = $storage->conn->status($folder, ['UIDVALIDITY']);
        $validity = $status['UIDVALIDITY'] ?? null;
        if ((!is_int($validity) && !is_string($validity))
            || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $validity)
            || (float) $validity > 4294967295
        ) {
            throw new RuntimeException('IMAP folder identity unavailable');
        }
        return (string) $validity;
    }

    protected function mailFolders($storage)
    {
        $folders = $storage->conn->listMailboxes('', '*');
        if (!is_array($folders) || count($folders) > 1000) {
            throw new RuntimeException('IMAP folder list unavailable');
        }
        foreach ($folders as $folder) {
            if (!is_string($folder) || $folder === '' || strlen($folder) > 255
                || !preg_match('//u', $folder) || preg_match('/[\x00-\x1f\x7f]/', $folder)
            ) {
                throw new RuntimeException('Invalid IMAP folder');
            }
        }
        return array_values($folders);
    }

    protected function quoteImapSearch($value)
    {
        return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $value) . '"';
    }

    protected function serializeHeaders($headers)
    {
        if (!is_array($headers) || count($headers) > self::EMAIL_PAGE_SIZE) {
            throw new RuntimeException('IMAP message list unavailable');
        }
        $result = [];
        foreach ($headers as $header) {
            $result[] = $this->serializeHeader($header);
        }
        return $result;
    }

    protected function serializeHeader($header)
    {
        if (!is_object($header)) {
            throw new RuntimeException('IMAP message header unavailable');
        }
        $uid = $header->uid ?? null;
        if (!(is_int($uid) || is_string($uid)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $uid)
            || (float) $uid > 4294967295) {
            throw new RuntimeException('IMAP message UID unavailable');
        }
        $read = static function ($name) use ($header) {
            return method_exists($header, 'get') ? $header->get($name) : ($header->{$name} ?? null);
        };
        $flags = $header->flags ?? [];
        if (!is_array($flags)) $flags = [];
        return [
            'uid' => (string) $uid,
            'subject' => $this->safeText($read('subject'), 512),
            'from' => $this->safeText($read('from'), 512),
            'to' => $this->safeText($read('to'), 512),
            'cc' => $this->safeText($read('cc'), 512),
            'date' => $this->safeText($read('date'), 128),
            'size' => isset($header->size) && is_numeric($header->size) ? max(0, (int) $header->size) : null,
            'flags' => array_values(array_filter(array_map(
                fn($flag) => $this->safeText($flag, 32),
                array_slice($flags, 0, 20)
            ), static fn($flag) => $flag !== '')),
        ];
    }

    protected function safeText($value, $maxBytes)
    {
        if (is_array($value)) {
            $value = implode(', ', array_filter(array_map(
                static fn($item) => is_scalar($item) ? (string) $item : '',
                $value
            ), static fn($item) => $item !== ''));
        } elseif (is_object($value) && method_exists($value, '__toString')) {
            $value = (string) $value;
        } elseif (!is_scalar($value)) {
            return '';
        } else {
            $value = (string) $value;
        }
        $value = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $value);
        if (!is_string($value)) return '';
        if (strlen($value) > $maxBytes) {
            $value = function_exists('mb_strcut') ? mb_strcut($value, 0, $maxBytes, 'UTF-8') : substr($value, 0, $maxBytes);
        }
        while ($value !== '' && !preg_match('//u', $value)) $value = substr($value, 0, -1);
        return $value;
    }

    protected function messageBody($message, $maxBytes = self::EMAIL_BODY_MAX_BYTES)
    {
        $parts = is_array($message->mime_parts ?? null) ? $message->mime_parts : [];
        if (count($parts) > self::EMAIL_MIME_PART_LIMIT) {
            throw new RuntimeException('IMAP message has too many MIME parts');
        }
        $plain = null;
        $html = null;
        $fetches = 0;
        foreach ($parts as $id => $part) {
            if (!is_object($part) || !empty($part->filename) || !method_exists($message, 'get_part_body')) continue;
            $type = strtolower((string) ($part->mimetype ?? ''));
            if ($type !== 'text/plain' && $type !== 'text/html') continue;
            if ($type === 'text/html' && $html !== null) continue;
            if (++$fetches > self::EMAIL_BODY_FETCH_LIMIT) {
                throw new RuntimeException('IMAP message body fetch limit exceeded');
            }
            $body = $message->get_part_body((string) $id, false, $maxBytes + 1);
            if (!is_string($body)) continue;
            if (strlen($body) > $maxBytes + 1) {
                throw new RuntimeException('IMAP message body exceeded requested limit');
            }
            if ($type === 'text/plain') {
                $plain = $body;
                break;
            }
            if ($type === 'text/html' && $html === null) $html = $body;
        }
        $body = $plain ?? $html;
        if (!is_string($body)) return ['', false, true];
        $truncated = strlen($body) > $maxBytes;
        if ($plain === null) {
            $body = html_entity_decode(strip_tags($body), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        }
        $truncated = $truncated || strlen($body) > $maxBytes;
        $body = $this->safeText(substr($body, 0, $maxBytes), $maxBytes);
        return [$body, $truncated, false];
    }

    protected function messageAttachments($message)
    {
        $items = is_array($message->attachments ?? null) ? $message->attachments : [];
        $truncated = count($items) > self::EMAIL_ATTACHMENT_LIMIT;
        $result = [];
        foreach (array_slice($items, 0, self::EMAIL_ATTACHMENT_LIMIT) as $part) {
            if (!is_object($part)) continue;
            $result[] = [
                'filename' => $this->safeText($part->filename ?? '', 255),
                'mimeType' => $this->safeText($part->mimetype ?? 'application/octet-stream', 127),
                'size' => isset($part->size) && is_numeric($part->size) ? max(0, (int) $part->size) : null,
            ];
        }
        return [$result, $truncated];
    }

    protected function readInput()
    {
        $stream = fopen('php://input', 'rb');
        if (!$stream) return false;
        $data = stream_get_contents($stream, 1025);
        fclose($stream);
        return $data;
    }

    /** Token is returned only to the authenticated Roundcube session, with no caching. */
    public function readToken()
    {
        $rcmail = rcmail::get_instance();
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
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
        $token = $rcmail->get_request_token();
        if (!is_string($token) || !preg_match('/^[A-Za-z0-9]{16,128}$/D', $token)) {
            $this->respond(500, ['code' => 'EMAIL_TOKEN_UNAVAILABLE']);
            return;
        }
        $this->respond(200, ['token' => $token]);
    }

    public function identity()
    {
        $rcmail = rcmail::get_instance();
        $userId = $_SESSION['user_id'] ?? null;
        $username = $_SESSION['username'] ?? null;
        $storageHost = $_SESSION['storage_host'] ?? null;
        $storagePort = $_SESSION['storage_port'] ?? null;
        $storageSecurity = $_SESSION['storage_ssl'] ?? null;

        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
            $this->respond(405, ['code' => 'METHOD_NOT_ALLOWED']);
            return;
        }
        if ($rcmail->task !== 'mail'
            || empty($userId)
            || empty($rcmail->user->ID)
            || (string) $userId !== (string) $rcmail->user->ID
            || !is_string($username) || trim($username) === ''
            || !is_string($storageHost) || trim($storageHost) === ''
            || !(is_int($storagePort) || (is_string($storagePort) && preg_match('/^[1-9][0-9]{0,4}$/D', $storagePort)))
            || (int) $storagePort < 1 || (int) $storagePort > 65535
            || !in_array($storageSecurity, ['ssl', 'imaps', 'tls'], true)
            || $rcmail->session->check_auth() !== true
        ) {
            $this->respond(401, ['code' => 'EMAIL_SESSION_REQUIRED']);
            return;
        }

        $this->respond(200, [
            'username' => $username,
            'storageHost' => $storageHost,
            'storagePort' => (int) $storagePort,
            'storageSecurity' => $storageSecurity,
        ]);
    }

    protected function respond($status, $body)
    {
        $encoded = json_encode($body);
        if ($encoded === false) {
            $status = 500;
            $encoded = '{"code":"EMAIL_IDENTITY_ENCODING_FAILED"}';
        }
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store, private');
        header('X-Content-Type-Options: nosniff');
        echo $encoded;
        exit;
    }

    /** Keep the complete batch envelope below the API transport cap without losing message order. */
    protected function fitBatchResponse(array $payload): ?array
    {
        $encoded = json_encode($payload);
        if ($encoded === false) return null;
        if (strlen($encoded) <= self::EMAIL_RESPONSE_MAX_BYTES) return $payload;
        if (!isset($payload['messages']) || !is_array($payload['messages'])) return null;

        $original = [];
        foreach ($payload['messages'] as $index => $item) {
            if (!is_array($item) || !isset($item['body']) || !is_string($item['body'])) return null;
            $original[$index] = $item['body'];
            $payload['messages'][$index]['body'] = '';
            if ($original[$index] !== '') $payload['messages'][$index]['bodyTruncated'] = true;
        }
        $minimum = json_encode($payload);
        if ($minimum === false || strlen($minimum) > self::EMAIL_RESPONSE_MAX_BYTES) return null;

        // Binary search the largest shared body fraction that fits after JSON escaping.
        $low = 0;
        $high = 10000;
        $best = $payload;
        while ($low <= $high) {
            $fraction = intdiv($low + $high, 2);
            $candidate = $payload;
            foreach ($original as $index => $body) {
                $targetBytes = intdiv(strlen($body) * $fraction, 10000);
                $prefix = $this->safeText(substr($body, 0, $targetBytes), $targetBytes);
                $candidate['messages'][$index]['body'] = $prefix;
                if ($prefix !== $body) $candidate['messages'][$index]['bodyTruncated'] = true;
            }
            $candidateJson = json_encode($candidate);
            if ($candidateJson !== false && strlen($candidateJson) <= self::EMAIL_RESPONSE_MAX_BYTES) {
                $best = $candidate;
                $low = $fraction + 1;
            } else {
                $high = $fraction - 1;
            }
        }

        $bestJson = json_encode($best);
        return $bestJson !== false && strlen($bestJson) <= self::EMAIL_RESPONSE_MAX_BYTES
            ? $best
            : null;
    }
}
