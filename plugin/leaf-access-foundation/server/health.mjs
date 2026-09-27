export function buildPluginHealth() {
  return {
    ok: true,
    code: 'PLUGIN_READY',
    plugin: 'leaf-access-foundation',
    stateEncrypted: true,
    callerBindingRequired: true,
    userMetadataIncluded: false,
  };
}
