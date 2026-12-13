import Foundation
import Capacitor
import AuthenticationServices
import CryptoKit

/**
 * NarsilAppleSignIn — native Sign in with Apple for the iOS app.
 *
 * Shows Apple's own sheet (Face ID / Touch ID / passcode) and hands the
 * identity token back to JavaScript, which signs in to Supabase with
 * `signInWithIdToken`. Compared with the web OAuth flow it replaces:
 *   - no Services ID, and no client secret that expires every 6 months;
 *   - no Safari sheet or custom-scheme redirect, so it behaves the same on
 *     iPhone and iPad (App Review tests on iPad).
 *
 * Supabase setup: Authentication → Providers → Apple → enabled, with the app's
 * bundle id `com.narsil.museum` in "Client IDs". Xcode setup: the App target
 * needs the "Sign in with Apple" capability. See native/ios/README.md.
 *
 * Nonce: JavaScript generates a random raw nonce and passes it in. Apple gets
 * its SHA-256 (hex) here, and Supabase gets the raw value, which it hashes and
 * compares with the token's `nonce` claim. That ties the token to this request.
 */
@objc(NarsilAppleSignIn)
public class NarsilAppleSignIn: CAPPlugin, CAPBridgedPlugin,
    ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding {

    public let identifier = "NarsilAppleSignIn"
    public let jsName = "NarsilAppleSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise)
    ]

    /// The JS call waiting for Apple's answer, and the controller showing the
    /// sheet. Both must be held strongly until a delegate method fires.
    private var pendingCall: CAPPluginCall?
    private var authController: ASAuthorizationController?

    @objc func signIn(_ call: CAPPluginCall) {
        guard let rawNonce = call.getString("nonce"), !rawNonce.isEmpty else {
            call.reject("nonce is required", "INVALID_ARGUMENT")
            return
        }

        DispatchQueue.main.async {
            if self.pendingCall != nil {
                call.reject("Sign in with Apple is already open.", "IN_PROGRESS")
                return
            }
            self.pendingCall = call

            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = Self.sha256Hex(rawNonce)

            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.authController = controller
            controller.performRequests()
        }
    }

    // MARK: - ASAuthorizationControllerPresentationContextProviding

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return self.bridge?.webView?.window ?? ASPresentationAnchor()
    }

    // MARK: - ASAuthorizationControllerDelegate

    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard let call = takePendingCall() else { return }

        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let idToken = String(data: tokenData, encoding: .utf8) else {
            call.reject("Apple did not return an identity token.", "NO_TOKEN")
            return
        }

        var result: [String: Any] = [
            "idToken": idToken,
            "user": credential.user
        ]
        if let codeData = credential.authorizationCode,
           let code = String(data: codeData, encoding: .utf8) {
            result["authorizationCode"] = code
        }
        // Apple shares the name and email on the FIRST authorization only.
        // JavaScript saves the name to the profile when it arrives.
        if let email = credential.email {
            result["email"] = email
        }
        if let given = credential.fullName?.givenName, !given.isEmpty {
            result["givenName"] = given
        }
        if let family = credential.fullName?.familyName, !family.isEmpty {
            result["familyName"] = family
        }
        call.resolve(result)
    }

    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        guard let call = takePendingCall() else { return }

        if let authError = error as? ASAuthorizationError, authError.code == .canceled {
            // Closing the sheet is a normal choice, not an error to show.
            call.reject("Sign in with Apple was cancelled.", "CANCELLED")
            return
        }
        call.reject(
            "Sign in with Apple failed: \(error.localizedDescription)",
            "FAILED",
            error
        )
    }

    // MARK: - Helpers

    private func takePendingCall() -> CAPPluginCall? {
        let call = pendingCall
        pendingCall = nil
        authController = nil
        return call
    }

    private static func sha256Hex(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}
