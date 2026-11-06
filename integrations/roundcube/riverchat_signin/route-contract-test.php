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
routeAssert(isset($plugin->hooks['unauthenticated']), 'anonymous Roundcube hook is registered');
routeAssert(isset($plugin->actions['plugin.riverchat_signin']), 'authenticated sign-in action is registered');
routeAssert(isset($plugin->actions['plugin.riverchat_signin_status']), 'authenticated readiness action is registered');

$route = $plugin->hooks['unauthenticated'];
$options = ['task' => 'login', 'http_code' => 200];
$_SERVER['REQUEST_METHOD'] = 'GET';
$_GET = ['_action' => 'plugin.riverchat_signin_status'];
$_POST = [];
$_COOKIE = [];
$returned = $route($options);
routeAssert($plugin->routed === ['status'], 'anonymous readiness request is handled before login output');
routeAssert($returned === $options, 'hook leaves Roundcube options unchanged after a returning test handler');

$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST = ['ticket' => 'test-ticket'];
$_GET = ['_action' => 'plugin.riverchat_signin'];
$route($options);
routeAssert($plugin->routed === ['status', 'signin'], 'query-routed sign-in POST is handled before login output');

$_POST = ['_action' => 'plugin.riverchat_signin'];
$_GET = [];
$route($options);
routeAssert($plugin->routed === ['status', 'signin'], 'POST body cannot spoof the query-routed action');

$_SERVER['REQUEST_METHOD'] = 'GET';
$_GET = ['_action' => 'plugin.riverchat_signin'];
$_POST = [];
$route($options);
routeAssert($plugin->routed === ['status', 'signin'], 'sign-in action is not accepted over GET');

$_GET = ['_action' => 'plugin.unrelated'];
$route($options);
routeAssert($plugin->routed === ['status', 'signin'], 'unrelated anonymous actions are not intercepted');

$route(['task' => 'mail', 'http_code' => 200]);
routeAssert($plugin->routed === ['status', 'signin'], 'non-login tasks are not intercepted');

fwrite(STDOUT, "Roundcube anonymous sign-in route contract passed.\n");
