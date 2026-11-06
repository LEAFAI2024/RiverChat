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

    public function status() { $this->routed[] = 'status'; }
    public function signIn() { $this->routed[] = 'signin'; }
}

function routeAssert($condition, $message)
{
    if (!$condition) {
        throw new RuntimeException('EMAIL_SIGNIN_ROUTE_CONTRACT_FAILED:' . $message);
    }
}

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
$route($authenticatedOptions);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin'],
    'conflicting Roundcube action is not intercepted',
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

$route(['task' => 'settings', 'action' => 'plugin.riverchat_signin']);
routeAssert(
    $plugin->routed === ['status', 'signin', 'signin', 'signin', 'status'],
    'tasks outside login and mail are not intercepted',
);

fwrite(STDOUT, "Roundcube early sign-in route contract passed.\n");
