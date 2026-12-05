// Android manifest hardening for Whale Radar AI.
// - Disables Android backup so SecureStore/AsyncStorage contents (API key,
//   RPC URL) are not extracted via adb backup / cloud backup.
// - Declares <queries> for the Solana Mobile Wallet Adapter scheme so the
//   app can discover wallet apps (e.g. Seed Vault wallet on Seeker) on
//   Android 11+ package-visibility rules.
const { withAndroidManifest } = require('@expo/config-plugins');

function withAndroidHardening(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;

    const application = manifest.application?.[0];
    if (application) {
      application.$['android:allowBackup'] = 'false';
    }

    manifest.queries = manifest.queries ?? [];
    const hasWalletQuery = manifest.queries.some((q) =>
      (q.intent ?? []).some((intent) =>
        (intent.data ?? []).some((d) => d.$?.['android:scheme'] === 'solana-wallet'),
      ),
    );
    if (!hasWalletQuery) {
      manifest.queries.push({
        intent: [
          {
            action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
            category: [{ $: { 'android:name': 'android.intent.category.BROWSABLE' } }],
            data: [{ $: { 'android:scheme': 'solana-wallet' } }],
          },
        ],
      });
    }

    return cfg;
  });
}

module.exports = withAndroidHardening;
