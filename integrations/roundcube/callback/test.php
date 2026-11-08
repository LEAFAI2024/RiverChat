<?php

declare(strict_types=1);

function callbackCheck(bool $ok, string $code): void
{
    if (!$ok) throw new RuntimeException($code);
}

$url = 'https://email-callback:8443/api/auth/leaf/email/private/drafts/redeem';
if (($argv[1] ?? '') === 'untrusted') {
    $curl = curl_init($url);
    curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5]);
    callbackCheck(curl_exec($curl) === false && curl_errno($curl) === CURLE_SSL_CACERT,
        'CALLBACK_MUST_REJECT_UNTRUSTED_CA');
    curl_close($curl);
    fwrite(STDOUT, "Untrusted CA rejected.\n");
    exit;
}

foreach ([['api', 33080], ['email-callback', 8443]] as [$host, $port]) {
    $ready = false;
    for ($attempt = 0; $attempt < 100; $attempt++) {
        $socket = @fsockopen($host, $port, $code, $message, 0.2);
        if ($socket !== false) { fclose($socket); $ready = true; break; }
        usleep(100000);
    }
    callbackCheck($ready, 'CALLBACK_NOT_READY');
}

class rcube_plugin {}
require '/plugins/riverchat_draft/riverchat_draft.php';
require '/plugins/riverchat_send/riverchat_send.php';
class CallbackDraftTest extends riverchat_draft
{
    public function check($mail, $previous = null): bool
    {
        return $this->authorizeBridge($mail, 'synthetic-grant', str_repeat('a', 64),
            str_repeat('b', 64), $previous === null ? 'create' : 'update', $previous);
    }
}
class CallbackSendTest extends riverchat_send
{
    public function check($mail): bool
    {
        return $this->authorizeBridge($mail, 'synthetic-grant', str_repeat('a', 64),
            str_repeat('b', 64), '11111111-1111-4111-8111-111111111111', str_repeat('c', 64));
    }
}
$mail = (object) ['config' => new class {
    public function get($key)
    {
        return match ($key) {
            'riverchat_draft_bridge_url' => 'https://email-callback:8443/api/auth/leaf/email/private/drafts/redeem',
            'riverchat_send_bridge_url' => 'https://email-callback:8443/api/auth/leaf/email/private/send/redeem',
            default => null,
        };
    }
}];
putenv('ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY=' . rtrim(strtr(base64_encode(str_repeat('t', 32)), '+/', '-_'), '='));
callbackCheck((new CallbackDraftTest())->check($mail), 'CALLBACK_DRAFT_CREATE_FAILED');
callbackCheck((new CallbackDraftTest())->check($mail, ['uid' => 11, 'uidValidity' => 2]), 'CALLBACK_DRAFT_UPDATE_FAILED');
callbackCheck((new CallbackSendTest())->check($mail), 'CALLBACK_SEND_FAILED');

foreach ([
    ['/api/auth/leaf/email/private/drafts/redeem', 'GET', 405],
    ['/api/auth/leaf/email/private/send/redeem', 'GET', 405],
    ['/api/auth/leaf/email/private/connect', 'POST', 404],
    ['/unrelated', 'POST', 404],
] as [$path, $method, $expected]) {
    $curl = curl_init('https://email-callback:8443' . $path);
    curl_setopt_array($curl, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5]);
    callbackCheck(curl_exec($curl) !== false && curl_getinfo($curl, CURLINFO_RESPONSE_CODE) === $expected,
        'CALLBACK_ROUTE_BOUNDARY_FAILED');
    curl_close($curl);
}
$curl = curl_init($url);
curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => '{}', CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5]);
callbackCheck(curl_exec($curl) !== false && curl_getinfo($curl, CURLINFO_RESPONSE_CODE) === 403,
    'CALLBACK_UNSIGNED_REQUEST_ACCEPTED');
curl_close($curl);

$curl = curl_init('https://incorrect-name:8443/');
curl_setopt_array($curl, [CURLOPT_RESOLVE => ['incorrect-name:8443:' . gethostbyname('email-callback')],
    CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5]);
callbackCheck(curl_exec($curl) === false && curl_errno($curl) === CURLE_SSL_CACERT,
    'CALLBACK_HOSTNAME_VERIFICATION_FAILED');
curl_close($curl);
fwrite(STDOUT, "Signed draft/create/update/send callbacks and TLS/route boundaries passed; API is synthetic, no mail sent.\n");
