<?php

class rcube_plugin
{
    public $registered = [];
    public function register_action($name, $callback) { $this->registered[] = $name; }
}

class rcmail
{
    public static $instance;
    public static function get_instance() { return self::$instance; }
}

require __DIR__ . '/riverchat_identity.php';

class test_identity extends riverchat_identity
{
    public $response;
    public $input = '{"operation":"folders"}';
    protected function respond($status, $body) { $this->response = [$status, $body]; }
    protected function readInput() { return $this->input; }
    public function inspectBody($message) { return $this->messageBody($message); }
    public function inspectHeader($header) { return $this->serializeHeader($header); }
    public function inspectBatchFit($payload) { return $this->fitBatchResponse($payload); }
}

class synthetic_header
{
    public $uid = 7;
    public $messageID = '<synthetic-source@example.test>';
    public $size = 128;
    public $flags = ['SEEN'];
    public function get($name) {
        return [
            'subject' => 'Synthetic subject',
            'from' => 'sender@example.test',
            'to' => 'owner@example.test',
            'cc' => '',
            'date' => 'Tue, 03 Nov 2026 09:00:00 +0800',
        ][$name] ?? null;
    }
}

class rcube_message
{
    public $headers;
    public $mime_parts;
    public $attachments;
    private $folder;
    public function __construct($uid, $folder) {
        $this->folder = $folder;
        $this->headers = rcmail::get_instance()->get_storage()->get_message($uid, $folder);
        $this->mime_parts = ['1' => (object) ['mimetype' => 'text/plain', 'filename' => '']];
        $this->attachments = [(object) [
            'filename' => 'brief.pdf', 'mimetype' => 'application/pdf', 'size' => 42,
        ]];
    }
    public function get_part_body($part, $formatted, $max_bytes) {
        $storage = rcmail::get_instance()->get_storage();
        return substr($storage->messageBodies[$this->folder] ?? 'Synthetic message body', 0, $max_bytes);
    }
}

function check($condition, $message)
{
    if (!$condition) throw new RuntimeException($message);
}

function instance($auth = true)
{
    $session = new class($auth) {
        private $allowed;
        public function __construct($allowed) { $this->allowed = $allowed; }
        public function check_auth() { return $this->allowed; }
    };
    return new class($session) {
        public $task = 'mail';
        public $user;
        public $session;
        public function __construct($session) { $this->user = (object) ['ID' => 4]; $this->session = $session; }
        public $storage;
        public function get_request_token() { return 'syntheticToken123456789'; }
        public function get_storage() { return $this->storage; }
    };
}

$plugin = new test_identity();
$header = new synthetic_header();
$header->uid = '4294967295';
check($plugin->inspectHeader($header)['uid'] === '4294967295', 'maximum UID rejected');
$header->uid = '4294967296';
try {
    $plugin->inspectHeader($header);
    throw new RuntimeException('out-of-range UID accepted');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'IMAP message UID unavailable', 'unexpected UID error');
}
$bodyFixture = new class {
    public $mime_parts = [];
    public $calls = [];
    public $responses = [];
    public function get_part_body($id, $formatted, $limit) {
        $this->calls[] = $id;
        return $this->responses[$id] ?? false;
    }
};
$bodyFixture->mime_parts = array_fill(0, 100, (object) ['mimetype' => 'text/html']);
$bodyFixture->mime_parts[] = (object) ['mimetype' => 'text/plain'];
$bodyFixture->responses = [0 => '<b>html</b>', 100 => 'plain'];
check($plugin->inspectBody($bodyFixture) === ['plain', false, false]
    && count($bodyFixture->calls) === 2, 'duplicate HTML parts caused repeated body fetches');
$bodyFixture->mime_parts = array_fill(0, 257, (object) ['mimetype' => 'text/plain']);
try {
    $plugin->inspectBody($bodyFixture);
    throw new RuntimeException('too many parts were accepted');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'IMAP message has too many MIME parts', 'unexpected part limit result');
}
$bodyFixture->mime_parts = array_fill(0, 17, (object) ['mimetype' => 'text/plain']);
$bodyFixture->responses = [];
$bodyFixture->calls = [];
try {
    $plugin->inspectBody($bodyFixture);
    throw new RuntimeException('too many body fetches were accepted');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'IMAP message body fetch limit exceeded'
        && count($bodyFixture->calls) === 16, 'body fetch limit failed');
}
$bodyFixture->mime_parts = [(object) ['mimetype' => 'text/plain']];
$bodyFixture->responses = [0 => str_repeat('a', 16386)];
try {
    $plugin->inspectBody($bodyFixture);
    throw new RuntimeException('oversized provider body was accepted');
} catch (RuntimeException $error) {
    check($error->getMessage() === 'IMAP message body exceeded requested limit', 'provider limit failed');
}
$bodyFixture->mime_parts = [(object) ['mimetype' => 'text/html']];
$bodyFixture->responses = [0 => str_repeat('<b></b>', 2340) . 'xx<b>'];
check(strlen($bodyFixture->responses[0]) === 16385, 'invalid HTML truncation fixture');
$htmlBody = $plugin->inspectBody($bodyFixture);
check($htmlBody[1] === true && $htmlBody[2] === false, 'truncated HTML was marked complete');
$plugin->init();
check($plugin->registered === ['plugin.riverchat_identity', 'plugin.riverchat_read_token', 'plugin.riverchat_email_read'], 'actions were not registered');
$_SERVER['REQUEST_METHOD'] = 'GET';
$_SESSION = ['user_id' => 4, 'username' => 'owner@example.test', 'storage_host' => 'mail.example.test', 'storage_port' => 993, 'storage_ssl' => 'ssl'];
rcmail::$instance = instance();
$plugin->identity();
check($plugin->response === [200, ['username' => 'owner@example.test', 'storageHost' => 'mail.example.test', 'storagePort' => 993, 'storageSecurity' => 'ssl']], 'authenticated identity rejected');
$plugin->readToken();
check($plugin->response === [200, ['token' => 'syntheticToken123456789']], 'authenticated token rejected');

rcmail::$instance = instance(false);
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'invalid session accepted');
$plugin->readToken();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'invalid token session accepted');

rcmail::$instance = instance();
$_SESSION['user_id'] = 5;
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'mismatched owner accepted');

$_SESSION['user_id'] = 4;
$_SESSION['storage_host'] = '';
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'missing host accepted');

$_SESSION['storage_host'] = 'mail.example.test';
$_SESSION['storage_ssl'] = null;
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'insecure storage accepted');

$_SESSION['storage_ssl'] = 'ssl';
$_SESSION['storage_port'] = '993.2';
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'invalid port accepted');

$_SESSION['storage_port'] = 993;
rcmail::$instance->task = 'login';
$plugin->identity();
check($plugin->response === [401, ['code' => 'EMAIL_SESSION_REQUIRED']], 'login task accepted');

$_SERVER['REQUEST_METHOD'] = 'POST';
$plugin->identity();
check($plugin->response === [405, ['code' => 'METHOD_NOT_ALLOWED']], 'unexpected method accepted');

rcmail::$instance = instance();
rcmail::$instance->storage = new class {
    public $conn;
    public $message = null;
    public $messages = [];
    public $searchCriteria = null;
    public $searchCharset = null;
    public $messageBodies = [];
    public $lastFolder = null;
    public function __construct() { $this->conn = new class {
        public $result = ['INBOX'];
        public $validity = [13, 13];
        public function listMailboxes($root, $pattern) { return $this->result; }
        public function status($folder, $items) {
            check(in_array($folder, ['INBOX', 'Archive'], true) && $items === ['UIDVALIDITY'], 'wrong source identity request');
            return ['UIDVALIDITY' => array_shift($this->validity)];
        }
    }; }
    public function check_connection() { return true; }
    public function list_messages($folder, $page, $sort, $order, $limit) {
        return [new synthetic_header()];
    }
    public function search($folder, $criteria, $charset, $sort) {
        $this->searchCriteria = $criteria;
        $this->searchCharset = $charset;
        return new class { public function count() { return 51; } };
    }
    public function get_message($uid, $folder) {
        $this->lastFolder = $folder;
        return array_key_exists($uid, $this->messages) ? $this->messages[$uid] : $this->message;
    }
};
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'wrong';
$plugin->readEmail();
check($plugin->response === [403, ['code' => 'EMAIL_REQUEST_TOKEN_INVALID']], 'invalid read token accepted');
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
$plugin->readEmail();
check($plugin->response === [200, ['folders' => ['INBOX']]], 'valid folders request failed');
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
$plugin->input = '{"operation":"list","folder":"INBOX"}';
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['page'] === 1
    && $plugin->response[1]['limit'] === 50
    && $plugin->response[1]['messages'][0]['uid'] === '7', 'real message list shape failed');
$plugin->input = json_encode(['operation' => 'search', 'folder' => 'INBOX', 'query' => 'quoted "query"']);
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['truncated'] === true
    && $plugin->response[1]['messages'][0]['subject'] === 'Synthetic subject'
    && strpos(rcmail::$instance->storage->searchCriteria, '\\"') !== false, 'bounded search shape failed');
$plugin->input = json_encode(['operation' => 'search', 'folder' => 'INBOX', 'query' => '邀請']);
$plugin->readEmail();
check($plugin->response[0] === 200
    && rcmail::$instance->storage->searchCharset === 'UTF-8'
    && substr_count(rcmail::$instance->storage->searchCriteria, '邀請') === 3, 'UTF-8 search criteria changed');
$plugin->input = json_encode([
    'operation' => 'search', 'folder' => 'INBOX', 'query' => '邀請', 'includeSourceIdentity' => true,
]);
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['uidValidity'] === '13', 'search source epoch missing');
$plugin->input = json_encode([
    'operation' => 'search', 'folder' => 'INBOX', 'since' => '2026-11-02', 'before' => '2026-11-09',
]);
$plugin->readEmail();
check($plugin->response[0] === 200
    && rcmail::$instance->storage->searchCriteria === 'SINCE 02-Nov-2026 BEFORE 09-Nov-2026', 'date-only search criteria failed');
$plugin->input = json_encode([
    'operation' => 'search', 'folder' => 'INBOX', 'query' => '合約', 'since' => '2024-02-29',
]);
$plugin->readEmail();
check($plugin->response[0] === 200
    && strpos(rcmail::$instance->storage->searchCriteria, 'SINCE 29-Feb-2024 (OR SUBJECT ') === 0
    && substr_count(rcmail::$instance->storage->searchCriteria, '合約') === 3, 'text and date criteria failed');
foreach ([
    [], ['since' => '2026-02-29'], ['since' => '2026-11-02 ALL'], ['since' => null],
    ['since' => '2026-11-09', 'before' => '2026-11-02'],
    ['since' => '2026-11-09', 'before' => '2026-11-09'],
    ['since' => '2026-11-02', 'query' => ''],
    ['since' => '2026-11-02', 'unknownFilter' => true],
] as $filters) {
    $plugin->input = json_encode(array_merge(['operation' => 'search', 'folder' => 'INBOX'], $filters));
    $plugin->readEmail();
    check($plugin->response[0] === 400, 'invalid date filter accepted');
}
rcmail::$instance->storage->conn->validity = [13, 13];
rcmail::$instance->storage->message = new synthetic_header();
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7"}';
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['body'] === 'Synthetic message body'
    && $plugin->response[1]['bodyUnavailable'] === false
    && $plugin->response[1]['attachments'][0]['filename'] === 'brief.pdf', 'real message body shape failed');
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7","uidValidity":"13"}';
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['uidValidity'] === '13', 'guarded single read omitted folder epoch');
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7","uidValidity":"13"}';
rcmail::$instance->storage->conn->validity = [13, 14];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'single read accepted folder epoch change during read');
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7","uidValidity":"13"}';
rcmail::$instance->storage->message = null;
rcmail::$instance->storage->conn->validity = [13, 14];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'single read did not recheck epoch after a missing UID');
rcmail::$instance->storage->message = new synthetic_header();
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7","uidValidity":"12"}';
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'single read accepted a stale folder epoch');
$plugin->input = '{"operation":"source","folder":"INBOX","uid":"7","uidValidity":"13"}';
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['uidValidity'] === '13'
    && $plugin->response[1]['messageId'] === '<synthetic-source@example.test>', 'source identity missing');
rcmail::$instance->storage->message->messageID = "<synthetic-source@example.test>\r\nBcc: other@example.test";
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response[0] === 200 && !array_key_exists('messageId', $plugin->response[1]), 'unsafe reply header exposed');
rcmail::$instance->storage->message->messageID = '<synthetic-source@example.test>';
rcmail::$instance->storage->conn->validity = [12];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'reused UID accepted');
rcmail::$instance->storage->conn->validity = [13, 14];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'changed folder identity accepted');
$plugin->input = '{"operation":"list","folder":"Archive"}';
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_FOLDER_INVALID']], 'unlisted folder accepted');
rcmail::$instance->storage->conn->result = ['INBOX', 'Archive'];
rcmail::$instance->storage->messageBodies = ['INBOX' => 'Inbox message', 'Archive' => 'Archive message'];
foreach (['INBOX' => 'Inbox message', 'Archive' => 'Archive message'] as $folder => $expectedBody) {
    rcmail::$instance->storage->conn->validity = [13, 13];
    $plugin->input = json_encode(['operation' => 'source', 'folder' => $folder, 'uid' => '7', 'uidValidity' => '13']);
    $plugin->readEmail();
    check($plugin->response[0] === 200 && $plugin->response[1]['message']['uid'] === '7'
        && $plugin->response[1]['body'] === $expectedBody && rcmail::$instance->storage->lastFolder === $folder,
        'same UID returned the wrong folder message');
}
$plugin->input = '{"operation":"list","folder":"Archive"}';
rcmail::$instance->storage->conn->result = false;
$plugin->readEmail();
check($plugin->response === [502, ['code' => 'EMAIL_READ_FAILED']], 'IMAP failure reported as empty folders');
$plugin->input = '{"operation":"read"}';
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_REQUEST_INVALID']], 'unsupported read operation accepted');

rcmail::$instance->storage->conn->result = ['INBOX'];
rcmail::$instance->storage->messageBodies['INBOX'] = str_repeat('Synthetic ', 300);
foreach (['7', '8'] as $uid) {
    $header = new synthetic_header();
    $header->uid = $uid;
    rcmail::$instance->storage->messages[$uid] = $header;
}
$plugin->input = json_encode([
    'operation' => 'read_many', 'folder' => 'INBOX', 'uids' => ['7', '8'],
    'bodyMaxBytes' => 1024, 'uidValidity' => '13',
]);
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response[0] === 200 && count($plugin->response[1]['messages']) === 2
    && $plugin->response[1]['messages'][1]['message']['uid'] === '8'
    && strlen($plugin->response[1]['messages'][0]['body']) === 1024
    && $plugin->response[1]['messages'][0]['bodyTruncated'] === true
    && $plugin->response[1]['messages'][0]['attachmentsOmitted'] === true
    && array_keys($plugin->response[1]['messages'][0]['message']) === ['uid', 'subject', 'from', 'date'],
    'compact bounded batch read failed');
$batchBody = str_repeat('\\', 16384);
$plugin->input = json_encode([
    'operation' => 'read_many', 'folder' => 'INBOX',
    'uids' => array_map('strval', range(1, 10)), 'uidValidity' => '13',
]);
foreach (range(1, 10) as $uid) {
    $header = new synthetic_header();
    $header->uid = (string) $uid;
    rcmail::$instance->storage->messages[(string) $uid] = $header;
}
rcmail::$instance->storage->messageBodies['INBOX'] = $batchBody;
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
$batchJson = json_encode($plugin->response[1]);
check($plugin->response[0] === 200 && is_string($batchJson)
    && strlen($batchJson) <= riverchat_identity::EMAIL_RESPONSE_MAX_BYTES
    && count($plugin->response[1]['messages']) === 10
    && $plugin->response[1]['messages'][0]['bodyTruncated'] === true,
    'near-limit batch did not reserve envelope space and truncate safely');
$boundary = ['messages' => [['body' => '']], 'uidValidity' => '13'];
$prefixBytes = strlen(json_encode($boundary));
$boundary['messages'][0]['body'] = str_repeat('x', riverchat_identity::EMAIL_RESPONSE_MAX_BYTES - $prefixBytes);
check(strlen(json_encode($boundary)) === riverchat_identity::EMAIL_RESPONSE_MAX_BYTES
    && $plugin->inspectBatchFit($boundary) === $boundary,
    'batch exactly at response limit was not preserved');
$boundary['messages'][0]['body'] .= 'x';
$fittedBoundary = $plugin->inspectBatchFit($boundary);
check(is_array($fittedBoundary)
    && strlen(json_encode($fittedBoundary)) <= riverchat_identity::EMAIL_RESPONSE_MAX_BYTES
    && $fittedBoundary['messages'][0]['bodyTruncated'] === true,
    'batch one byte over response limit was not reduced');
$unicodePayload = ['messages' => [['body' => str_repeat('郵件', 100000)]], 'uidValidity' => '13'];
$fittedUnicode = $plugin->inspectBatchFit($unicodePayload);
check(is_array($fittedUnicode)
    && strlen(json_encode($fittedUnicode)) <= riverchat_identity::EMAIL_RESPONSE_MAX_BYTES
    && preg_match('//u', $fittedUnicode['messages'][0]['body']) === 1
    && $fittedUnicode['messages'][0]['bodyTruncated'] === true,
    'oversized UTF-8 batch body was not safely truncated');
rcmail::$instance->storage->messages['8'] = null;
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_MESSAGE_NOT_FOUND']], 'missing batch UID returned partial success');
$header = new synthetic_header();
$header->uid = '8';
rcmail::$instance->storage->messages['8'] = $header;
rcmail::$instance->storage->conn->validity = [13, 14];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'mixed folder epochs accepted');
rcmail::$instance->storage->conn->validity = [14, 14];
$plugin->input = json_encode(['operation' => 'read_many', 'folder' => 'INBOX', 'uids' => ['7', '8'], 'uidValidity' => '13']);
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'stale expected batch epoch accepted');
foreach ([[], ['7', '7'], ['0'], ['4294967296'], array_fill(0, 11, '7')] as $uids) {
    $plugin->input = json_encode([
        'operation' => 'read_many', 'folder' => 'INBOX', 'uids' => $uids, 'uidValidity' => '13',
    ]);
    $plugin->readEmail();
    check($plugin->response[0] === 400, 'invalid batch accepted');
}
$plugin->input = json_encode(['operation' => 'read_many', 'folder' => 'INBOX', 'uids' => ['99'], 'uidValidity' => '13']);
rcmail::$instance->storage->messages['99'] = null;
rcmail::$instance->storage->conn->validity = [13, 13];
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_MESSAGE_NOT_FOUND']], 'missing UID was reported as success');
$plugin->input = json_encode(['operation' => 'read_many', 'folder' => 'INBOX', 'uids' => ['99'], 'uidValidity' => '13']);
rcmail::$instance->storage->conn->validity = [13, 14];
$plugin->readEmail();
check($plugin->response === [409, ['code' => 'EMAIL_SOURCE_STALE']], 'missing UID with changed epoch was not rejected as stale');
$plugin->input = json_encode(['operation' => 'read_many', 'folder' => 'INBOX', 'uids' => ['7']]);
$plugin->readEmail();
check($plugin->response[0] === 400, 'batch without expected folder epoch accepted');
echo "Identity, token, read, source and batch checks passed\n";
