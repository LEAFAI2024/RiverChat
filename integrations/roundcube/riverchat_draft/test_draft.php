<?php

class rcube_plugin {
    public $actions = [];
    public function register_action($name, $callback) { $this->actions[] = $name; }
}
class rcmail {
    public static $instance;
    public static function get_instance() { return self::$instance; }
}
require __DIR__ . '/riverchat_draft.php';

class test_draft extends riverchat_draft {
    public $response;
    public $input = '';
    public $allowed = true;
    public $seen = [];
    protected function readInput() { return $this->input; }
    protected function respond($status, $body) { $this->response = [$status, $body]; }
    protected function authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operation, $previous) {
        $this->seen = [$ticket, $mimeHash, $sessionHash, $operation, $previous];
        if (!$this->allowed) return false;
        $this->allowed = false;
        return true;
    }
}
function check($condition, $message) { if (!$condition) throw new RuntimeException($message); }

$conn = new class {
    public $validities = [13, 13];
    public $searches = [];
    public $raw = '';
    public function status($folder, $items) {
        check($folder === 'Drafts' && $items === ['UIDVALIDITY'], 'wrong folder status');
        return ['UIDVALIDITY' => array_shift($this->validities)];
    }
    public function search($folder, $criteria, $uids) {
        check($folder === 'Drafts' && $uids === true, 'invalid search');
        check(str_contains($criteria, 'HEADER Message-ID') || preg_match('/^UID [1-9][0-9]*$/D', $criteria), 'invalid search criteria');
        $values = array_shift($this->searches);
        return new class($values) {
            private $values;
            public function __construct($values) { $this->values = $values; }
            public function is_error() { return !is_array($this->values); }
            public function get() { return $this->values; }
        };
    }
    public function handlePartBody($folder, $uid, $isUid, $part, $encoding, $print, $file, $formatted, $max) {
        check($folder === 'Drafts' && $uid === '7' && $isUid && $max === 120001, 'unsafe raw fetch');
        return $this->raw;
    }
};
$storage = new class($conn) {
    public $conn;
    public $writes = 0;
    public $result = '7';
    public $uidplus = true;
    public $deletions = [];
    public $deleteResult = true;
    public function __construct($conn) { $this->conn = $conn; }
    public function check_connection() { return true; }
    public function folder_exists($folder) { return $folder === 'Drafts'; }
    public function get_capability($capability) { return $capability === 'UIDPLUS' && $this->uidplus; }
    public function save_message($folder, &$mime, $headers, $file, $flags) {
        check($folder === 'Drafts' && $flags === ['DRAFT'], 'wrong write destination');
        $this->writes++;
        return $this->result;
    }
    public function delete_message($uids, $folder) {
        check($folder === 'Drafts', 'delete used wrong folder');
        $this->deletions[] = $uids;
        return $this->deleteResult;
    }
};
$session = new class { public function check_auth() { return true; } };
$config = new class { public function get($key) { return $key === 'drafts_mbox' ? 'Drafts' : null; } };
rcmail::$instance = new class($session, $config, $storage) {
    public $task = 'mail';
    public $user;
    public $session;
    public $config;
    private $storage;
    public function __construct($session, $config, $storage) {
        $this->user = (object) ['ID' => 4];
        $this->session = $session;
        $this->config = $config;
        $this->storage = $storage;
    }
    public function get_request_token() { return 'syntheticToken123456789'; }
    public function get_storage() { return $this->storage; }
};
$_SESSION = ['user_id' => 4];
$_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
$_SERVER['HTTP_X_RIVERCHAT_DRAFT_GRANT'] = str_repeat('a', 50);
$_SERVER['HTTP_COOKIE'] = 'roundcube_sessid=synthetic';
$plugin = new test_draft();
$plugin->init();
check($plugin->actions === ['plugin.riverchat_draft_create', 'plugin.riverchat_draft_update'], 'actions missing');
$operationId = '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8';
$mime = "From: owner@example.test\r\nMessage-ID: <" . $operationId . "@riverchat.invalid>\r\n\r\nSynthetic draft";
$plugin->input = json_encode(['mime' => base64_encode($mime), 'operationId' => $operationId]);
$plugin->createDraft();
check($plugin->response === [200, ['uid' => 7, 'uidValidity' => 13]], 'draft receipt invalid');
check($plugin->seen === [str_repeat('a', 50), hash('sha256', $mime), hash('sha256', $_SERVER['HTTP_COOKIE']), 'create', null], 'bridge was not bound to actual input');
$conn->validities = [13, 13];
$plugin->createDraft();
check($plugin->response[0] === 403 && $storage->writes === 1, 'replay wrote another draft');

$updateId = '19e310b0-5b24-4152-8e34-8d565c887414';
$updateMime = "From: owner@example.test\r\nMessage-ID: <" . $updateId . "@riverchat.invalid>\r\n\r\nUpdated draft";
$plugin->input = json_encode([
    'mime' => base64_encode($updateMime), 'operationId' => $updateId,
    'previous' => ['uidValidity' => 13, 'uid' => 7],
]);
$plugin->allowed = true;
$storage->result = '8';
$conn->validities = [13, 13, 13];
$conn->searches = [['7'], ['7'], []];
$plugin->updateDraft();
check($plugin->response === [200, ['uid' => 8, 'uidValidity' => 13]], 'draft update receipt invalid');
check($storage->deletions === [['7']], 'update did not target only the old UID');
check($plugin->seen[3] === 'update' && $plugin->seen[4] === ['uidValidity' => 13, 'uid' => 7], 'update grant was not bound to prior identity');

$count = $storage->writes;
$storage->uidplus = false;
$plugin->allowed = true;
$conn->validities = [13];
$plugin->updateDraft();
check($plugin->response === [409, ['code' => 'EMAIL_DRAFT_UPDATE_UNSUPPORTED']] && $storage->writes === $count, 'update without UIDPLUS was not rejected before write');
$storage->uidplus = true;
$plugin->allowed = true;
$conn->validities = [13];
$plugin->input = json_encode([
    'mime' => base64_encode($updateMime), 'operationId' => $updateId,
    'previous' => ['uid' => 7, 'uidValidity' => 12],
]);
$plugin->updateDraft();
check($plugin->response === [409, ['code' => 'EMAIL_DRAFT_CONFLICT']] && $storage->writes === $count, 'stale prior UIDVALIDITY was not rejected before write');

$plugin->allowed = true;
$conn->validities = [13, 13];
$conn->searches = [['7'], ['7']];
$storage->deleteResult = false;
$plugin->input = json_encode([
    'mime' => base64_encode($updateMime), 'operationId' => $updateId,
    'previous' => ['uid' => 7, 'uidValidity' => 13],
]);
$plugin->updateDraft();
check($plugin->response === [502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']], 'failed old-draft deletion was reported as success');
$storage->deleteResult = true;

$plugin->allowed = true;
$plugin->input = json_encode(['mime' => base64_encode($mime), 'operationId' => $operationId]);
$conn->validities = [13, 14];
$plugin->createDraft();
check($plugin->response === [502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']], 'changed folder identity was accepted');
$plugin->allowed = true;
$storage->result = true;
$conn->validities = [13, 13];
$plugin->createDraft();
check($plugin->response === [502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']], 'success without APPENDUID was accepted');
$storage->uidplus = false;
$mime = "From: owner@example.test\r\nMessage-ID: <" . $operationId . "@riverchat.invalid>\r\n\r\nSynthetic draft";
$plugin->input = json_encode(['mime' => base64_encode($mime), 'operationId' => $operationId]);
$plugin->allowed = true;
$conn->validities = [13, 13];
$conn->searches = [[], ['7']];
$conn->raw = $mime;
$plugin->createDraft();
check($plugin->response === [200, ['uid' => 7, 'uidValidity' => 13]], 'verified draft UID was not recovered');
$plugin->allowed = true;
$conn->validities = [13, 13];
$conn->searches = [[], ['7']];
$conn->raw = 'different content';
$plugin->createDraft();
check($plugin->response === [502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']], 'different content was accepted');
$plugin->allowed = true;
$conn->validities = [13, 13];
$conn->searches = [[], ['7', '8']];
$plugin->createDraft();
check($plugin->response === [502, ['code' => 'EMAIL_DRAFT_OUTCOME_UNCERTAIN']], 'ambiguous search was accepted');
$count = $storage->writes;
$plugin->allowed = true;
$conn->validities = [13];
$conn->searches = [['7']];
$plugin->createDraft();
check($plugin->response[0] === 502 && $storage->writes === $count, 'existing Message-ID was overwritten');
$plugin->allowed = true;
$conn->validities = [13];
$conn->searches = [null];
$plugin->createDraft();
check($plugin->response[0] === 502 && $storage->writes === $count, 'search failure wrote a draft');
$count = $storage->writes;
$plugin->allowed = true;
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'bad';
$plugin->createDraft();
check($plugin->response[0] === 403 && $storage->writes === $count, 'invalid token wrote a draft');
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
$_SESSION['user_id'] = 5;
$plugin->createDraft();
check($plugin->response[0] === 401 && $storage->writes === $count, 'other session wrote a draft');
$_SESSION['user_id'] = 4;
$storage->uidplus = true;
$storage->result = '7';
$conn->validities = [13, 13];
$plugin->allowed = true;
$header = "Message-ID: <" . $operationId . "@riverchat.invalid>\r\n\r\n";
$plugin->input = json_encode(['mime' => base64_encode($header . str_repeat('x', 120000 - strlen($header))), 'operationId' => $operationId]);
check(strlen($plugin->input) === riverchat_draft::INPUT_MAX_BYTES, 'incorrect maximum request size');
$plugin->createDraft();
check($plugin->response[0] === 200 && $storage->writes === $count + 1, 'maximum MIME rejected');
$plugin->input = json_encode(['mime' => base64_encode($header . str_repeat('x', 120001 - strlen($header))), 'operationId' => $operationId]);
$plugin->createDraft();
check($plugin->response[0] === 400 && $storage->writes === $count + 1, 'oversized MIME accepted');
foreach ([119998, 119999, 120000] as $size) {
    $conn->validities = [13, 13];
    $plugin->allowed = true;
    $raw = $header . str_repeat(chr(251), $size - strlen($header));
    $plugin->input = json_encode(['mime' => base64_encode($raw), 'operationId' => $operationId], JSON_UNESCAPED_SLASHES);
    check(strlen($plugin->input) <= riverchat_draft::INPUT_MAX_BYTES && str_contains($plugin->input, '+')
        && str_contains($plugin->input, '/'), 'invalid JSON boundary fixture');
    $plugin->createDraft();
    check($plugin->response[0] === 200 && $plugin->seen[1] === hash('sha256', $raw),
        'valid JSON boundary rejected or MIME changed');
}
$bridgeKey = str_repeat(chr(9), 32);
$derived = hash_hkdf('sha256', $bridgeKey, 32, 'leaf-email-draft-bridge-v1/hmac', '');
$message = "POST\n/api/auth/leaf/email/private/drafts/redeem\n1794010000\n" . str_repeat('a', 50)
    . "\n" . str_repeat('b', 64) . "\n" . str_repeat('c', 64) . "\ncreate\n-";
check(hash_hmac('sha256', $message, $derived) === 'abe07a3daf959975c3ef13f344468fdda29b6fec1b3cc26572c3808354be9068', 'Node/PHP bridge signature mismatch');
echo "draft contract passed\n";
