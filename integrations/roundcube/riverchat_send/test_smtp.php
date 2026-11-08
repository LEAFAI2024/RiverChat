<?php

// Run inside the pinned Roundcube image with --network none. Only container loopback is used.
if (($argv[1] ?? '') === 'sink') {
    $server = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
    if (!$server) throw new RuntimeException('SMTP sink could not listen');
    echo stream_socket_get_name($server, false), "\n";
    flush();
    $connection = stream_socket_accept($server, 10);
    if (!$connection) throw new RuntimeException('SMTP sink received no connection');
    stream_set_timeout($connection, 5);
    fwrite($connection, "220 localhost synthetic SMTP sink\r\n");
    $record = ['from' => null, 'recipients' => [], 'messages' => []];
    while (($line = fgets($connection)) !== false) {
        $command = rtrim($line, "\r\n");
        if (preg_match('/^(EHLO|HELO) /', $command)) {
            fwrite($connection, "250 localhost\r\n");
        } elseif (str_starts_with($command, 'MAIL FROM:')) {
            $record['from'] = substr($command, 10);
            fwrite($connection, "250 sender accepted\r\n");
        } elseif (str_starts_with($command, 'RCPT TO:')) {
            $record['recipients'][] = substr($command, 8);
            fwrite($connection, "250 recipient accepted\r\n");
        } elseif ($command === 'DATA') {
            fwrite($connection, "354 send data\r\n");
            $message = '';
            while (($data = fgets($connection)) !== false && $data !== ".\r\n") {
                $message .= str_starts_with($data, '..') ? substr($data, 1) : $data;
            }
            $record['messages'][] = $message;
            if ($argv[3] === 'disconnect') break;
            fwrite($connection, "250 message accepted\r\n");
        } elseif ($command === 'QUIT') {
            fwrite($connection, "221 goodbye\r\n");
            break;
        } elseif ($command === 'RSET') {
            fwrite($connection, "250 reset\r\n");
        } else {
            fwrite($connection, "500 unexpected command\r\n");
        }
    }
    file_put_contents($argv[2], json_encode($record, JSON_THROW_ON_ERROR));
    fclose($connection);
    fclose($server);
    exit(0);
}

set_exception_handler(function ($error) {
    fwrite(STDERR, get_class($error) . ': ' . $error->getMessage() . "\n");
    exit(1);
});
$root = '/usr/src/roundcubemail/';
define('RCUBE_INSTALL_PATH', $root);
define('RCUBE_CONFIG_DIR', $root . 'config/');
define('RCUBE_LOCALIZATION_DIR', $root . 'program/localization/');
require $root . 'vendor/autoload.php';
require $root . 'program/lib/Roundcube/bootstrap.php';

// Session and bridge authority are synthetic boundaries; SMTP and PEAR socket code are real.
class rcmail {
    public static $instance;
    public static function get_instance() { return self::$instance; }
}
require __DIR__ . '/riverchat_send.php';
class smtp_test_send extends riverchat_send {
    public $input;
    public $response;
    public $allowed = true;
    protected function readInput() { return $this->input; }
    protected function respond($status, $body) { $this->response = [$status, $body]; }
    protected function authorizeBridge($rcmail, $ticket, $mimeHash, $sessionHash, $operationId, $envelopeHash) {
        if (!$this->allowed) return false;
        $this->allowed = false;
        return true;
    }
}
function check($condition, $message) {
    if (!$condition) throw new RuntimeException($message);
}

$operationId = '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8';
$mime = "From: owner@example.test\r\nTo: customer@example.test\r\n"
    . "Message-ID: <{$operationId}@example.test>\r\nSubject: Synthetic SMTP test\r\n"
    . "MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n"
    . "Synthetic message. No external delivery.\r\n.Dot-stuffed line\r\n中文測試\r\n";

$multipart = substr($mime, 0, strpos($mime, 'MIME-Version:'))
    . "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=leaf-smtp-test\r\n\r\n"
    . "--leaf-smtp-test\r\nContent-Type: text/plain; charset=UTF-8\r\n"
    . "Content-Transfer-Encoding: base64\r\n\r\n" . base64_encode('合成附件測試') . "\r\n"
    . "--leaf-smtp-test\r\nContent-Type: application/octet-stream\r\n"
    . "Content-Disposition: attachment; filename=synthetic.bin\r\n"
    . "Content-Transfer-Encoding: base64\r\n\r\n" . base64_encode("\0\xffSynthetic bytes") . "\r\n"
    . "--leaf-smtp-test--\r\n";

foreach ([
    'text-accept' => [$mime, 'accept'],
    'text-disconnect' => [$mime, 'disconnect'],
    'attachment-accept' => [$multipart, 'accept'],
    'attachment-disconnect' => [$multipart, 'disconnect'],
] as $case => [$mime, $mode]) {
    $recordPath = tempnam(sys_get_temp_dir(), 'leaf-smtp-');
    if ($recordPath === false) throw new RuntimeException('SMTP record could not be created');
    $process = null;
    $pipes = [];
    $smtp = null;
    try {
        $process = proc_open([PHP_BINARY, __FILE__, 'sink', $recordPath, $mode], [
            0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w'],
        ], $pipes);
        if (!is_resource($process)) throw new RuntimeException('SMTP sink process could not start');
        stream_set_timeout($pipes[1], 10);
        $endpoint = trim((string) fgets($pipes[1]));
        check((bool) preg_match('/^127\.0\.0\.1:\d+$/D', $endpoint), 'SMTP sink address invalid');
        $framework = rcube::get_instance();
        $framework->config->set('smtp_timeout', 3);
        $framework->config->set('smtp_helo_host', 'localhost');
        $framework->config->set('smtp_debug', false);
        $smtp = new rcube_smtp();
        check($smtp->connect($endpoint, null, '', ''), 'Real Roundcube SMTP connection failed');
        rcmail::$instance = new class($smtp) {
            public $task = 'mail';
            public $user;
            public $session;
            public $smtp;
            public function __construct($smtp) {
                $this->smtp = $smtp;
                $this->user = (object) ['ID' => 4];
                $this->session = new class { public function check_auth() { return true; } };
            }
            public function get_request_token() { return 'syntheticToken123456789'; }
            public function smtp_init($connect = false) {}
        };
        $_SESSION = ['user_id' => 4];
        $_SERVER['REQUEST_METHOD'] = 'POST';
        $_SERVER['HTTP_X_ROUNDCUBE_REQUEST'] = 'syntheticToken123456789';
        $_SERVER['HTTP_X_RIVERCHAT_SEND_GRANT'] = str_repeat('g', 50);
        $_SERVER['HTTP_COOKIE'] = 'roundcube_sessid=synthetic';
        $plugin = new smtp_test_send($framework->plugins);
        $plugin->input = json_encode([
            'mime' => base64_encode($mime), 'operationId' => $operationId,
            'from' => 'owner@example.test',
            'recipients' => ['customer@example.test', 'hidden@example.test'],
        ], JSON_THROW_ON_ERROR);
        $plugin->send();
        check($plugin->response === ($mode === 'accept'
            ? [200, ['accepted' => true]]
            : [502, ['code' => 'EMAIL_SEND_OUTCOME_UNCERTAIN']]), 'SMTP result contract failed');
        $plugin->send();
        check($plugin->response === [403, ['code' => 'EMAIL_SEND_DENIED']], 'Replay was not denied');
        $smtp->disconnect();
        $smtp = null;
        foreach ($pipes as $pipe) fclose($pipe);
        $pipes = [];
        check(proc_close($process) === 0, 'SMTP sink process failed');
        $process = null;
        $record = json_decode(file_get_contents($recordPath), true, 512, JSON_THROW_ON_ERROR);
        check($record['from'] === '<owner@example.test>', 'SMTP envelope sender changed');
        check($record['recipients'] === ['<customer@example.test>', '<hidden@example.test>'],
            'SMTP recipients changed or Bcc envelope was lost');
        check(count($record['messages']) === 1, 'SMTP replay or dropped response caused duplicate DATA');
        check($record['messages'][0] === $mime, 'Real SMTP changed approved MIME header/body bytes');
        echo "Roundcube real SMTP loopback {$case}: exact MIME, envelope and one DATA passed.\n";
    } finally {
        if ($smtp) $smtp->disconnect();
        if (is_resource($process)) {
            proc_terminate($process);
            foreach ($pipes as $pipe) if (is_resource($pipe)) fclose($pipe);
            proc_close($process);
        }
        unlink($recordPath);
    }
}
