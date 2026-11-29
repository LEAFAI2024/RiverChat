<?php

/**
 * RiverChat session bridge for Roundcube.
 *
 * The bridge lets an explicitly allowlisted RiverChat parent request a native
 * Roundcube logout without weakening Roundcube's CSRF protection.
 */
class riverchat_session extends rcube_plugin
{
    public function init()
    {
        $this->load_config();
        $this->add_texts('localization/', true);

        $rcmail = rcmail::get_instance();
        if (!$rcmail->config->get('skin_logo')) {
            $rcmail->config->set('skin_logo', '/images/leaf-logo.png');
        }
        $origins = $rcmail->config->get('riverchat_session_parent_origins', []);
        $origins = array_values(array_filter((array) $origins, static function ($origin) {
            if (!is_string($origin)) {
                return false;
            }

            $parts = parse_url($origin);

            return is_array($parts)
                && isset($parts['scheme'], $parts['host'])
                && in_array($parts['scheme'], ['http', 'https'], true)
                && ($parts['scheme'] === 'https'
                    || in_array(strtolower($parts['host']), ['localhost', '127.0.0.1', '[::1]'], true))
                && !array_key_exists('user', $parts)
                && !array_key_exists('pass', $parts)
                && !array_key_exists('path', $parts)
                && !array_key_exists('query', $parts)
                && !array_key_exists('fragment', $parts);
        }));

        $rcmail->output->set_env('riverchat_session_parent_origins', $origins);
        if ($rcmail->task === 'mail') {
            require_once __DIR__ . '/riverchat_filex_attachment.php';
            $this->include_script('riverchat_filex_attachment.js');
            if (in_array($rcmail->action, ['compose', 'reply', 'forward'], true)) {
                $this->add_button([
                    'command' => 'riverchat-filex-attachment',
                    'type' => 'link',
                    'class' => 'filex-attachment',
                    'label' => 'attachfromfilex',
                    'title' => 'attachfromfilex',
                    'innerclass' => 'inner',
                    'tabindex' => 2,
                ], 'toolbar');
            }
            $this->register_action(
                'riverchat_filex_attachment',
                [new riverchat_filex_attachment(), 'attach']
            );
        }
        $username = $rcmail->user && $rcmail->user->ID
            ? $rcmail->user->get_username()
            : null;
        $rcmail->output->set_env('riverchat_session_username', $username);
        $this->include_script('riverchat_session.js');
    }
}
