import AuthenticationServices
import Capacitor
import DeclaredAgeRange

// The two things no ready-made plugin does the way we need: Apple's age question,
// and another company's sign-in page that comes back to the app.
@objc(SurfPlugin)
public class SurfPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "SurfPlugin"
    public let jsName = "Surf"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "age", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signInPage", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?

    /// Only "at least 18", "under 18" or "unknown" leaves this function, never an age.
    /// An older iPhone, a refusal or an error is "unknown".
    @objc func age(_ call: CAPPluginCall) {
        let gate = call.getInt("from") ?? 18
        guard #available(iOS 26.0, *) else {
            call.resolve(["age": "unknown"])
            return
        }
        Task { @MainActor in
            guard let screen = self.bridge?.viewController else {
                call.resolve(["age": "unknown"])
                return
            }
            var answer = "unknown"
            if let response = try? await AgeRangeService.shared.requestAgeRange(ageGates: gate, in: screen),
               case let .sharing(range) = response {
                if let lowest = range.lowerBound, lowest >= gate {
                    answer = "adult"
                } else if let highest = range.upperBound, highest < gate {
                    answer = "under"
                }
            }
            call.resolve(["age": answer])
        }
    }

    @objc func signInPage(_ call: CAPPluginCall) {
        guard let url = URL(string: call.getString("url") ?? ""), url.scheme == "https",
              let scheme = call.getString("scheme") else {
            call.reject("A web address is needed")
            return
        }
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { back, _ in
                self.session = nil
                call.resolve(back.map { ["url": $0.absoluteString] } ?? [:])
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() {
                self.session = nil
                call.resolve([:])
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

class SurfViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SurfPlugin())
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}
