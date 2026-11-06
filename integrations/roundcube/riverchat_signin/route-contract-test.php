<?php

class rcube_plugin
{
    public $actions = [];
    public $hooks = [];

    public function load_config() {}
    public function register_action($name, $callback) { $this->actions[$name] = $callback; }
    public function add_hook($name, $callback) { $this->hooks[$name] = $callback; }
}

class rcube_utils
{
    const INPUT_GET = 1;
    const INPUT_POST = 2;
    const INPUT_GPC = 7;

    public static function get_input_string($name, $source)
    {
        $values = $source === self::INPUT_POST ? $_POST : $_GET;
        $value = $values[$name] ?? null;
        return is_string($value) ? $value : null;
    }
}

require __DIR__ . '/riverchat_signin.php';

class route_contract_signin extends riverchat_signin
{
    public $routed = [];
    public $failures = [];
    public $scopeAllowed = true;
    protected function checkReadOnlyScope($scope) { return $this->scopeAllowed; }

    public function status() { $this->routed[] = 'status'; }
    public function signIn() { $this->routed[] = 'signin'; }
    protected function fail($rcmail, $status, $code)
    {
        $this->failures[] = [$status, $code];
        throw new RuntimeException('ROUTE_REJECTED');
    }
}

class route_contract_config
{
    public $values = [];
    public function set($name, $value) { $this->values[$name] = $value; }
    public function get($name, $default = null)
    {
        return $name === 'riverchat_session_parent_origins' ? ['http://127.0.0.1:33090'] : $default;
    }
}

class rcmail
{
    public static $instance;
    public $config;
    public $killed = false;
    public function kill_session() { $this->killed = true; }

    public static function get_instance() { return self::$instance; }
}

class sign_in_handler_contract extends riverchat_signin
{
    public $rejections = [];

    public function renderFailurePage($rcmail, $code)
    {
        return $this->failurePage($rcmail, $code);
    }

    protected function fail($rcmail, $status, $code)
    {
        $this->rejections[] = [$status, $code];
        throw new RuntimeException('SIGNIN_REJECTED');
    }
}

function routeAssert($condition, $message)
{
    if (!$condition) {
        throw new RuntimeException('EMAIL_SIGNIN_ROUTE_CONTRACT_FAILED:' . $message);
    }
}

$rcmail = new rcmail();
$rcmail->config = new route_contract_config();
rcmail::$instance = $rcmail;

$plugin = new route_contract_signin();
$plugin->init();
routeAssert(isset($plugin->hooks['startup']), 'early Roundcube startup hook is registered');
routeAssert(!isset($plugin->hooks['unauthenticated']), 'bridge actions do not rely on anonymous-only routing');
routeAssert(!isset($plugin->actions['plugin.riverchat_signin']), 'sign-in does not fall through to action_handler');
routeAssert(!isset($plugin->actions['plugin.riverchat_signin_status']), 'readiness does not fall through to action_handler');

$route = $plugin->hooks['startup'];
$options = ['task' => 'login', 'action' => 'plugin.riverchat_signin_status'];
$_SERVER['REQUEST_METHOD'] = 'GET';
$_GET = ['_action' => 'plugin.riverchat_signin_status'];
$_POST = [];
$_COOKIE = [];
$returned = $route($options);
routeAssert($plugin->routed === ['status'], 'anonymous readiness request is handled at startup');
routeAssert($returned === $options, 'startup hook leaves Roundcube options unchanged after a returning test handler');

$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST = ['ticket' => 'test-ticket'];
$_GET = ['_action' => 'plugin.riverchat_signin'];
$options = ['task' => 'login', 'action' => 'plugin.riverchat_signin'];
$route($options);
routeAssert($plugin->routed === ['status', 'signin'], 'anonymous query-routed sign-in POST is handled at startup');

$authenticatedOptions = ['task' => 'mail', 'action' => 'plugin.riverchat_signin'];
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin'],
    'authenticated sign-in POST is handled before Roundcube request security check',
);

$_POST = ['_action' => 'plugin.riverchat_signin'];
$_GET = [];
$authenticatedOptions['action'] = 'plugin.riverchat_signin';
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin'],
    'POST body cannot spoof the query-routed action',
);

$_GET = ['_action' => 'plugin.riverchat_signin'];
$_POST = ['_action' => 'plugin.unrelated', 'ticket' => 'test-ticket'];
$authenticatedOptions['action'] = 'plugin.unrelated';
try {
    $route($authenticatedOptions);
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'ROUTE_REJECTED', 'mismatched action fails closed');
}
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin'],
    'conflicting Roundcube action is not passed to a sign-in handler',
);
routeAssert(
    $plugin->failures === [[400, 'route_action_mismatch']],
    'conflicting action records a safe route mismatch code',
);

$_SERVER['REQUEST_METHOD'] = 'GET';
$_GET = ['_action' => 'plugin.riverchat_signin'];
$_POST = [];
$authenticatedOptions['action'] = 'plugin.riverchat_signin';
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin', 'signin'],
    'GET sign-in action is routed to the sign-in handler',
);

$_SERVER['REQUEST_METHOD'] = 'POST';
$_GET = ['_action' => 'plugin.riverchat_signin_status'];
$authenticatedOptions['action'] = 'plugin.riverchat_signin_status';
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin', 'signin', 'status'],
    'non-GET readiness action is routed to the readiness handler',
);

$_GET = ['_action' => 'plugin.unrelated'];
$authenticatedOptions['action'] = 'plugin.unrelated';
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin', 'signin', 'status'],
    'unrelated actions are not intercepted',
);

$_GET = ['_action' => 'plugin.riverchat_signin'];
try {
    $route(['task' => 'settings', 'action' => 'plugin.riverchat_signin']);
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'ROUTE_REJECTED', 'unexpected task fails closed');
}
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin', 'signin', 'status'],
    'tasks outside login and mail are not intercepted',
);
routeAssert(
    $plugin->failures === [[400, 'route_action_mismatch'], [400, 'route_task_rejected']],
    'bridge requests rejected by the route fail closed with safe reason codes',
);

$handler = new sign_in_handler_contract();
$_SERVER['HTTP_ORIGIN'] = 'https://attacker.example';
$failurePage = $handler->renderFailurePage($rcmail, 'origin_rejected');
routeAssert(
    strpos($failurePage, 'parent.postMessage') !== false,
    'failure page emits a diagnostic message for a configured trusted origin',
);
routeAssert(
    strpos($failurePage, 'http://127.0.0.1:33090') !== false,
    'failure message targets the configured RiverChat origin',
);
routeAssert(
    strpos($failurePage, 'https://attacker.example') === false,
    'failure page never targets the rejected Origin',
);

$_POST = [];
$_SERVER['REQUEST_METHOD'] = 'GET';
try {
    $handler->signIn();
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'SIGNIN_REJECTED', 'method rejection is caught');
}
routeAssert($handler->rejections === [[403, 'method_rejected']], 'sign-in requires POST');

$_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['HTTP_ORIGIN'] = 'https://attacker.example';
try {
    $handler->signIn();
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'SIGNIN_REJECTED', 'origin rejection is caught');
}
routeAssert(
    $handler->rejections === [[403, 'method_rejected'], [403, 'origin_rejected']],
    'sign-in requires an exact configured parent Origin',
);

$_SERVER['HTTP_ORIGIN'] = 'null';
try {
    $handler->signIn();
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'SIGNIN_REJECTED', 'opaque origin rejection is caught');
}
routeAssert(
    $handler->rejections[2] === [403, 'origin_rejected'],
    'Origin: null cannot reach ticket redemption',
);

$_SERVER['HTTP_ORIGIN'] = 'http://127.0.0.1:33090';
$_POST = ['ticket' => 'invalid'];
try {
    $handler->signIn();
} catch (RuntimeException $error) {
    routeAssert($error->getMessage() === 'SIGNIN_REJECTED', 'invalid ticket rejection is caught');
}
routeAssert(
    $handler->rejections === [
        [403, 'method_rejected'],
        [403, 'origin_rejected'],
        [403, 'origin_rejected'],
        [400, 'ticket_invalid'],
    ],
    'valid POST and Origin still require a one-time ticket',
);

fwrite(STDOUT, "Roundcube early sign-in route contract passed.\n");


$_SESSION['riverchat_read_only_scope'] = 'test-scope';
$_GET = [];
$_POST = [];
$_SERVER['REQUEST_METHOD'] = 'GET';
$route(['task' => 'mail', 'action' => 'show']);
routeAssert($rcmail->config->values['mail_read_time'] === -1, 'read-only does not mark mail seen');
routeAssert($rcmail->config->values['mdn_requests'] === 2, 'read-only does not send a receipt');
$route(['task' => 'logout', 'action' => '']);
routeAssert($rcmail->config->values['logout_purge'] === false, 'logout does not purge trash');
routeAssert($rcmail->config->values['logout_expunge'] === false, 'logout does not expunge');
routeAssert($rcmail->config->values['create_default_folders'] === false, 'no mailbox auto creation');
foreach ([['mail', 'send'], ['mail', 'delete'], ['mail', 'mark'], ['mail', 'move'], ['mail', 'sendmdn'], ['settings', 'save-prefs']] as [$task, $action]) {
    try {
        $route(['task' => $task, 'action' => $action]);
        routeAssert(false, 'write route must be rejected');
    } catch (RuntimeException $failure) {
        routeAssert(end($plugin->failures) === [403, 'readonly_action_denied'], 'write rejected before dispatch');
    }
}
$plugin->scopeAllowed = false;
try {
    $route(['task' => 'mail', 'action' => 'list']);
    routeAssert(false, 'revoked read-only scope must fail');
} catch (RuntimeException $failure) {
    routeAssert(end($plugin->failures) === [403, 'readonly_session_denied'], 'revoked scope rejected');
    routeAssert($rcmail->killed, 'revocation destroys the local Roundcube session');
}
unset($_SESSION['riverchat_read_only_scope']);
