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
}

class synthetic_header
{
    public $uid = 7;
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

class synthetic_message extends synthetic_header
{
    public $mime_parts;
    public $attachments;
    public function __construct() {
        $this->mime_parts = ['1' => (object) ['mimetype' => 'text/plain', 'filename' => '']];
        $this->attachments = [(object) [
            'filename' => 'brief.pdf', 'mimetype' => 'application/pdf', 'size' => 42,
        ]];
    }
    public function get_part_body($part, $formatted, $max_bytes) { return 'Synthetic message body'; }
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
    public $searchCriteria = null;
    public function __construct() { $this->conn = new class {
        public $result = ['INBOX'];
        public function listMailboxes($root, $pattern) { return $this->result; }
    }; }
    public function check_connection() { return true; }
    public function list_messages($folder, $page, $sort, $order, $limit) {
        return [new synthetic_header()];
    }
    public function search($folder, $criteria, $charset, $sort) {
        $this->searchCriteria = $criteria;
        return new class { public function count() { return 51; } };
    }
    public function get_message($uid, $folder) { return $this->message; }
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
rcmail::$instance->storage->message = new synthetic_message();
$plugin->input = '{"operation":"read","folder":"INBOX","uid":"7"}';
$plugin->readEmail();
check($plugin->response[0] === 200 && $plugin->response[1]['body'] === 'Synthetic message body'
    && $plugin->response[1]['bodyUnavailable'] === false
    && $plugin->response[1]['attachments'][0]['filename'] === 'brief.pdf', 'real message body shape failed');
$plugin->input = '{"operation":"list","folder":"Archive"}';
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_FOLDER_INVALID']], 'unlisted folder accepted');
rcmail::$instance->storage->conn->result = false;
$plugin->readEmail();
check($plugin->response === [502, ['code' => 'EMAIL_READ_FAILED']], 'IMAP failure reported as empty folders');
$plugin->input = '{"operation":"read"}';
$plugin->readEmail();
check($plugin->response === [400, ['code' => 'EMAIL_REQUEST_INVALID']], 'unsupported read operation accepted');

echo "14 identity, token, and read checks passed\n";
