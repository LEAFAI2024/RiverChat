<?php

// Isolated test fixture: accepts only the synthetic mailbox and synthetic password below.
$context = stream_context_create(['ssl' => [
    'local_cert' => '/tmp/riverchat-test-cert.pem',
    'local_pk' => '/tmp/riverchat-test-key.pem',
]]);
$server = stream_socket_server('tls://127.0.0.1:1143', $errno, $error, STREAM_SERVER_BIND | STREAM_SERVER_LISTEN, $context);
if (!$server) throw new RuntimeException('Synthetic IMAP could not start');
while ($client = @stream_socket_accept($server, 90)) {
    stream_set_timeout($client, 15);
    fwrite($client, "* OK synthetic IMAP ready\r\n");
    while (($line = fgets($client)) !== false) {
        if (!preg_match('/^(\S+)\s+(\S+)(?:\s+(.*))?$/', trim($line), $matches)) continue;
        $tag = $matches[1];
        $command = strtoupper($matches[2]);
        $args = $matches[3] ?? '';
        $reply = '';
        if ($command === 'CAPABILITY') $reply = "* CAPABILITY IMAP4rev1 NAMESPACE\r\n";
        elseif ($command === 'LOGIN' && (strpos($args, 'synthetic@example.test') === false || strpos($args, 'synthetic-password') === false)) {
            fwrite($client, "$tag NO invalid synthetic credentials\r\n");
            continue;
        } elseif ($command === 'NAMESPACE') $reply = "* NAMESPACE ((\"\" \"/\")) NIL NIL\r\n";
        elseif ($command === 'LIST' || $command === 'LSUB') $reply = "* $command (\\HasNoChildren) \"/\" \"INBOX\"\r\n";
        elseif ($command === 'STATUS') $reply = "* STATUS \"INBOX\" (MESSAGES 0 UNSEEN 0 RECENT 0 UIDNEXT 1 UIDVALIDITY 1)\r\n";
        elseif ($command === 'SELECT' || $command === 'EXAMINE') $reply = "* FLAGS (\\Seen)\r\n* 0 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1] ok\r\n* OK [UIDNEXT 1] ok\r\n";
        elseif ($command === 'LOGOUT') $reply = "* BYE synthetic logout\r\n";
        fwrite($client, $reply . "$tag OK synthetic complete\r\n");
        if ($command === 'LOGOUT') break;
    }
    fclose($client);
}
