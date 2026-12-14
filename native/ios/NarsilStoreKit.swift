import Foundation
import UIKit
import Capacitor
import StoreKit

/**
 * NarsilStoreKit — StoreKit 2 bridge for Narsil Pro.
 *
 * Exists so the backend can verify purchases itself. The one thing our server
 * needs is `VerificationResult.jwsRepresentation` — the signed transaction
 * Apple's App Store Server Library validates against Apple's root
 * certificates. Third-party purchase wrappers reshape purchases into their own
 * formats and don't reliably surface that string, which is why this is written
 * by hand.
 *
 * Deliberately NOT done here: deciding whether the user is entitled. This class
 * takes payment and reports signed transactions. Whether a subscription is live
 * is answered by our backend asking Apple, never by the device — a jailbroken
 * phone can say anything.
 *
 * Requires iOS 15+ for the StoreKit 2 API.
 */
@objc(NarsilStoreKit)
public class NarsilStoreKit: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NarsilStoreKit"
    public let jsName = "NarsilStoreKit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "entitlements", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise)
    ]

    /// Listens for renewals and for purchases made outside the app (Ask to Buy
    /// approvals, App Store subscription page). Without this, a renewal that
    /// happens while the app is backgrounded is never reported to our server.
    private var updatesTask: Task<Void, Never>?

    override public func load() {
        updatesTask = Task.detached { [weak self] in
            for await update in Transaction.updates {
                guard let self else { return }
                guard case .verified(let transaction) = update else { continue }
                // Retained until JavaScript listens: at a cold start, StoreKit
                // replays pending transactions (an Ask to Buy approved while
                // the app was closed) before the web view has registered its
                // listener, and the event would otherwise be dropped.
                self.notifyListeners("transactionUpdated", data: [
                    "jws": update.jwsRepresentation,
                    "productId": transaction.productID
                ], retainUntilConsumed: true)
                await transaction.finish()
            }
        }
    }

    deinit {
        updatesTask?.cancel()
    }

    // MARK: - getProducts

    @objc func getProducts(_ call: CAPPluginCall) {
        guard let ids = call.getArray("productIds", String.self), !ids.isEmpty else {
            call.reject("productIds is required")
            return
        }

        Task {
            do {
                let products = try await Product.products(for: ids)
                var described: [[String: Any]] = []
                for product in products {
                    let info = await Self.describe(product)
                    described.append(info)
                }
                call.resolve(["products": described])
            } catch {
                call.reject("Could not load products: \(error.localizedDescription)")
            }
        }
    }

    /// Price and period are returned already localised. Never format a price in
    /// JavaScript — App Review rejects paywalls showing the wrong currency, and
    /// `displayPrice` is the only string guaranteed correct in every storefront.
    ///
    /// A free trial is reported only when THIS Apple Account can still get it.
    /// Apple allows one introductory offer per subscription group, so someone
    /// who already used the trial would otherwise see "Start free trial" and
    /// be charged at once (guideline 3.1.2 / 2.3.1(a), "false price").
    private static func describe(_ product: Product) async -> [String: Any] {
        var trialDays = 0
        if let subscription = product.subscription,
           let offer = subscription.introductoryOffer,
           offer.paymentMode == .freeTrial {
            let eligible = await subscription.isEligibleForIntroOffer
            if eligible {
                trialDays = days(in: offer.period)
            }
        }

        var period = ""
        if let unit = product.subscription?.subscriptionPeriod.unit {
            switch unit {
            case .day: period = "day"
            case .week: period = "week"
            case .month: period = "month"
            case .year: period = "year"
            @unknown default: period = ""
            }
        }

        return [
            "id": product.id,
            "displayPrice": product.displayPrice,
            "displayName": product.displayName,
            "description": product.description,
            "period": period,
            "trialDays": trialDays
        ]
    }

    private static func days(in period: Product.SubscriptionPeriod) -> Int {
        switch period.unit {
        case .day: return period.value
        case .week: return period.value * 7
        case .month: return period.value * 30
        case .year: return period.value * 365
        @unknown default: return 0
        }
    }

    // MARK: - purchase

    @objc func purchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId") else {
            call.reject("productId is required")
            return
        }

        Task {
            do {
                guard let product = try await Product.products(for: [productId]).first else {
                    call.reject("Product \(productId) is not available")
                    return
                }

                let result = try await product.purchase()

                switch result {
                case .success(let verification):
                    // `.unverified` means Apple's own signature check failed on
                    // device. Refuse it here rather than forwarding a bad token
                    // and letting the server produce a confusing error.
                    guard case .verified(let transaction) = verification else {
                        call.reject("This purchase could not be verified.")
                        return
                    }
                    // Finish only after handing the JWS back. The server is the
                    // thing that records entitlement; finishing first would risk
                    // losing the transaction if the app died in between.
                    call.resolve([
                        "cancelled": false,
                        "transaction": [
                            "jws": verification.jwsRepresentation,
                            "productId": transaction.productID
                        ]
                    ])
                    await transaction.finish()

                case .userCancelled:
                    // A normal outcome, not an error — the JS layer treats a
                    // rejected promise as something worth showing the user.
                    call.resolve(["cancelled": true, "transaction": NSNull()])

                case .pending:
                    // Ask to Buy / SCA. Approval arrives later on
                    // `Transaction.updates`, which `load()` is listening to.
                    // Reported separately so the paywall can say so instead
                    // of silently treating it as a cancel.
                    call.resolve(["cancelled": false, "pending": true, "transaction": NSNull()])

                @unknown default:
                    call.resolve(["cancelled": true, "transaction": NSNull()])
                }
            } catch {
                call.reject("Purchase failed: \(error.localizedDescription)")
            }
        }
    }

    // MARK: - restore

    /// Required by App Review for any app selling a subscription, and the
    /// recovery path after a reinstall or a new device.
    @objc func restore(_ call: CAPPluginCall) {
        Task {
            // Force a refresh from the App Store first; `currentEntitlements`
            // alone can be stale on a freshly installed app. This may ask for
            // the Apple Account password, so it only runs when the user taps
            // Restore Purchases.
            try? await AppStore.sync()
            let transactions = await Self.currentAutoRenewables()
            call.resolve(["transactions": transactions])
        }
    }

    // MARK: - entitlements

    /// Same answer as `restore`, without `AppStore.sync()` — so it never shows
    /// a password prompt and can run silently at launch and after sign-in.
    /// That is what lets a guest's purchase follow them into an account they
    /// create later (guideline 5.1.1(v): buying must not require an account).
    @objc func entitlements(_ call: CAPPluginCall) {
        Task {
            let transactions = await Self.currentAutoRenewables()
            call.resolve(["transactions": transactions])
        }
    }

    // MARK: - manageSubscriptions

    /// Apple's own "Manage subscriptions" sheet, inside the app (iOS 15+).
    /// Unlike a link to the App Store's subscriptions page, it also lists
    /// sandbox subscriptions — the ones TestFlight testers and App Review buy.
    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                call.reject("There is no window to show subscriptions in.", "UNAVAILABLE")
                return
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject(
                    "Could not open subscription management: \(error.localizedDescription)",
                    "FAILED"
                )
            }
        }
    }

    private static func currentAutoRenewables() async -> [[String: Any]] {
        var transactions: [[String: Any]] = []
        for await entitlement in Transaction.currentEntitlements {
            guard case .verified(let transaction) = entitlement else { continue }
            guard transaction.productType == .autoRenewable else { continue }
            transactions.append([
                "jws": entitlement.jwsRepresentation,
                "productId": transaction.productID
            ])
        }
        return transactions
    }
}
