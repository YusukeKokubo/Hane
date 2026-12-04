// パスキー（WebAuthn）を使えないと、ページにすぐ知らせる。
// Electron は鍵を選ぶ画面を持たず、頼みに答えないまま待たせ続けるので、パスワードへ切り替えるサイトでも止まってしまう。
// 個人の署名ではプラットフォームのパスキーも使えないため、使えるふりをせずに断る。
import { contextBridge } from 'electron';

if (process.isMainFrame) {
  contextBridge.executeInMainWorld({
    func: () => {
      const credentials = navigator.credentials;
      if (!credentials || typeof PublicKeyCredential === 'undefined') return;
      const refuse = () => Promise.reject(new DOMException('このブラウザではパスキーを使えません。', 'NotAllowedError'));
      const get = credentials.get.bind(credentials);
      const create = credentials.create.bind(credentials);
      credentials.get = (options?: CredentialRequestOptions) => {
        if (!options?.publicKey) return get(options);
        // 入力欄に候補を出すための裏の頼みは、ほかのブラウザでも候補がなければ待ったままなので、そのまま待たせる。
        if (options.mediation === 'conditional') return new Promise(() => {});
        return refuse();
      };
      credentials.create = (options?: CredentialCreationOptions) => (options?.publicKey ? refuse() : create(options));
      PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
      const pkc = PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> };
      const capabilities = pkc.getClientCapabilities?.bind(PublicKeyCredential);
      if (capabilities) {
        pkc.getClientCapabilities = async () => ({
          ...(await capabilities()),
          conditionalCreate: false,
          conditionalGet: false,
          hybridTransport: false,
          passkeyPlatformAuthenticator: false,
          userVerifyingPlatformAuthenticator: false,
        });
      }
    },
  });
}
