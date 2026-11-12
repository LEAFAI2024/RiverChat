<?php

class rcube_plugin {
    public $actions = [];
    public function register_action($name, $callback) { $this->actions[] = $name; }
}
class rcmail {
    public static $instance;
    public static function get_instance() { return self::$instance; }
}
require __DIR__ . '/riverchat_send.php';

class test_send extends riverchat_send {
    public $response;
    public $input = '';
    public $allowed = true;
    public $seen = [];
    public $bridgeCalls = 0;
    protected function readInput() { return $this->input; }
    protected function respond($status, $body) { $this->response = [$status, $body]; }
    protected function authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operationId, $envelopeHash) {
        $this->bridgeCalls++;
        $this->seen = [$ticket, $mimeHash, $sessionHash, $operationId, $envelopeHash];
        if (!$this->allowed) return false;
        $this->allowed = false;
        return true;
    }
}
function check($condition, $message) { if (!$condition) throw new RuntimeException($message); }

$smtp = new class {
    public $calls = [];
    public $accepted = true;
    public function send_mail($from, $recipients, $headers, $body) {
        $this->calls[] = [$from, $recipients, $headers, $body];
        return $this->accepted;
    }
};
$session = new class { public function check_auth() { return true; } };
$config = new class {
    public function get($key) {
        if ($key === 'riverchat_send_bridge_url') return 'https://example.test/api/auth/leaf/email/private/send/redeem';
        if ($key === 'sent_mbox') return 'INBOX.Sent';
        return null;
    }
};
$storage = new class {
    public $saveCalls = [];
    public $savedUid = '64';
    public $uidValidity = '991';
    public $messageId = '<5ba66f5d-f41c-476e-97fa-3f5d457ff1a8@example.test>';
    public $searchUids = ['64'];
    public function save_message($folder, &$mime, $headers, $isFile, $flags) {
        $this->saveCalls[] = [$folder, $mime, $headers, $isFile, $flags];
        return $this->savedUid;
    }
    public function search($folder, $criteria, $charset) {
        return new class($this->searchUids) {
            private $uids;
            public function __construct($uids) { $this->uids = $uids; }
            public function get() { return $this->uids; }
        };
    }
    public function folder_data($folder) { return ['UIDVALIDITY' => $this->uidValidity]; }
    public function get_message_headers($uid, $folder, $force) {
        return (object) ['messageID' => $this->messageId];
    }
};
rcmail::$instance = new class($session, $config, $smtp, $storage) {
    public $task = 'mail';
    public $user;
    public $session;
    public $config;
    public $smtp;
    public $storage;
    public $connectCalls = 0;
    public function __construct($session, $config, $smtp, $storage) {
        $this->user = (object) ['ID' => 4];
        $this->session = $session;
        $this->config = $config;
        $this->smtp = $smtp;
        $this->storage = $storage;
    }
    public function get_request_token() { return 'syntheticToken123456789'; }
    public function smtp_init($connect = false) { $this->connectCalls++; }
    public function get_storage() { return $this->storage; }
};
$_SESSION = ['user_id' => 4];
$_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
$_SERVER['HTTP_X_RIVERCHAT_SEND_GRANT'] = str_repeat('g', 50);
$_SERVER['HTTP_COOKIE'] = 'roundcube_sessid=synthetic';

$plugin = new test_send();
$plugin->init();
check($plugin->actions === ['plugin.riverchat_send'], 'send action missing');
$operationId = '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8';
$mime = "From: owner@example.test\r\nTo: customer@example.test\r\nMessage-ID: <" . $operationId . "@example.test>\r\n\r\nSynthetic body";
$plugin->input = json_encode([
    'mime' => base64_encode($mime), 'operationId' => $operationId,
    'from' => 'owner@example.test', 'recipients' => ['customer@example.test'],
]);
$plugin->send();
check($plugin->response === [200, [
    'accepted' => true,
    'sent' => ['folder' => 'INBOX.Sent', 'uid' => '64', 'uidValidity' => '991'],
]], 'verified Sent receipt invalid');
check($storage->saveCalls[0] === ['INBOX.Sent', $mime, '', false, ['SEEN']],
    'the approved MIME was not saved to the configured Sent folder');
check(count($smtp->calls) === 1 && rcmail::$instance->connectCalls === 1, 'SMTP was not called exactly once');
check($smtp->calls[0] === [
    'owner@example.test', ['customer@example.test'],
    "From: owner@example.test\r\nTo: customer@example.test\r\nMessage-ID: <" . $operationId . "@example.test>\r\n",
    'Synthetic body',
], 'approved MIME bytes/envelope changed before SMTP');
check($plugin->seen === [
    str_repeat('g', 50), hash('sha256', $mime), hash('sha256', $_SERVER['HTTP_COOKIE']),
    $operationId, hash('sha256', json_encode(['owner@example.test', ['customer@example.test']], JSON_UNESCAPED_SLASHES)),
], 'grant was not bound to the exact content, session and envelope');

$smtpCallsBeforeRejections = count($smtp->calls);
$bridgeCallsBeforeRejections = $plugin->bridgeCalls;
$plugin->allowed = true;
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'invalidCsrfToken';
$plugin->send();
check($plugin->response[0] === 403 && count($smtp->calls) === $smtpCallsBeforeRejections,
    'invalid CSRF token reached SMTP');
check($plugin->bridgeCalls === $bridgeCallsBeforeRejections, 'invalid CSRF token redeemed a grant');
unset($_SERVER['HTTP_X_ROUNDCUBE_REQUEST']);
$plugin->send();
check($plugin->response[0] === 403 && count($smtp->calls) === $smtpCallsBeforeRejections,
    'missing CSRF token reached SMTP');
$_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';

$plugin->allowed = true;
$bccOnlyMime = "From: owner@example.test\r\nMessage-ID: <" . $operationId . "@example.test>\r\n\r\nSynthetic Bcc-only body";
$storage->savedUid = true;
$plugin->input = json_encode([
    'mime' => base64_encode($bccOnlyMime), 'operationId' => $operationId,
    'from' => 'owner@example.test', 'recipients' => ['hidden@example.test'],
]);
$plugin->send();
check($plugin->response === [200, [
    'accepted' => true,
    'sent' => ['folder' => 'INBOX.Sent', 'uid' => '64', 'uidValidity' => '991'],
]] && count($smtp->calls) === 2,
    'Bcc-only send without a Bcc MIME header was rejected');
check($smtp->calls[1][1] === ['hidden@example.test'], 'Bcc-only recipient was not in SMTP envelope');

$plugin->allowed = true;
$bccMime = "From: owner@example.test\r\nTo: customer@example.test\r\nMessage-ID: <"
    . $operationId . "@example.test>\r\n\r\nSynthetic Bcc body";
$bccMime = str_replace("\r\n\r\n", "\r\nBcc: hidden@example.test\r\n\r\n", $bccMime);
$plugin->input = json_encode([
    'mime' => base64_encode($bccMime), 'operationId' => $operationId,
    'from' => 'owner@example.test', 'recipients' => ['customer@example.test', 'hidden@example.test'],
]);
$plugin->send();
check($plugin->response[0] === 400 && count($smtp->calls) === 2,
    'Bcc MIME header was not rejected before SMTP');

$plugin->allowed = false;
$storage->savedUid = '64';
$plugin->input = json_encode([
    'mime' => base64_encode($mime), 'operationId' => $operationId,
    'from' => 'owner@example.test', 'recipients' => ['customer@example.test'],
]);
$plugin->send();
check($plugin->response[0] === 403 && count($smtp->calls) === 2, 'grant replay sent a duplicate');
$plugin->allowed = true;
$smtp->accepted = false;
$plugin->send();
check($plugin->response === [502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']], 'SMTP failure was not uncertain');
check(count($smtp->calls) === 3, 'failed SMTP result caused an in-process retry');

$plugin->allowed = true;
$smtp->accepted = true;
$storage->messageId = '<different-message@example.test>';
$plugin->send();
check($plugin->response === [502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']],
    'a Sent copy with a different Message-ID was treated as a verified receipt');
check(count($smtp->calls) === 4, 'receipt verification failure caused an SMTP retry');
$storage->messageId = '<' . $operationId . '@example.test>';

$before = count($smtp->calls);
$plugin->allowed = true;
$plugin->input = json_encode([
    'mime' => base64_encode(str_replace('customer@example.test', 'other@example.test', $mime)),
    'operationId' => $operationId, 'from' => 'owner@example.test',
    'recipients' => ['customer@example.test'],
]);
$plugin->send();
check($plugin->response[0] === 400 && count($smtp->calls) === $before, 'MIME/envelope mismatch reached SMTP');

$_SESSION['user_id'] = 5;
$plugin->input = json_encode([
    'mime' => base64_encode($mime), 'operationId' => $operationId,
    'from' => 'owner@example.test', 'recipients' => ['customer@example.test'],
]);
$plugin->send();
check($plugin->response[0] === 401 && count($smtp->calls) === $before, 'other session reached SMTP');

echo "Roundcube send action contract passed: exact MIME/envelope, current session, one-use grant, no duplicate SMTP dispatch. Synthetic SMTP only.\n";
