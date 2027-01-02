import AVFoundation
import AuthenticationServices
import Capacitor
import DeclaredAgeRange

// What no ready-made plugin does the way we need: Apple's age question, another
// company's sign-in page that comes back to the app, a chime over music, and the rest
// timer on the lock screen (RestCard.swift).
@objc(SurfPlugin)
public class SurfPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding, AVAudioPlayerDelegate {
    public let identifier = "SurfPlugin"
    public let jsName = "Surf"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "age", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signInPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "chime", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showRest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endRest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restOver", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeRestChange", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?
    private var player: AVAudioPlayer?

    override public func load() {
        guard #available(iOS 16.2, *) else { return }
        DispatchQueue.main.async {
            RestCard.onChange = { [weak self] in self?.notifyListeners("restChange", data: [:]) }
        }
        // Back in the app with the rest over, the workout screen says so itself.
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in RestCard.inTurn { await RestCard.endIfOver() } }
        }
    }

    /// Times are milliseconds since 1970, as JavaScript counts them.
    @objc func showRest(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve()
            return
        }
        guard let from = call.getDouble("startsAt"), let to = call.getDouble("endsAt"), from <= to else {
            call.reject("A rest needs a start and an end")
            return
        }
        let state = RestAttributes.ContentState(
            exercise: call.getString("exercise") ?? "", detail: call.getString("detail") ?? "",
            startsAt: Date(timeIntervalSince1970: from / 1000), endsAt: Date(timeIntervalSince1970: to / 1000),
            alertTitle: call.getString("alertTitle") ?? "", alertBody: call.getString("alertBody") ?? "",
            alertSound: call.getBool("alertSound") ?? true,
            lateTitle: call.getString("lateTitle") ?? "", lateBody: call.getString("lateBody") ?? ""
        )
        DispatchQueue.main.async {
            RestCard.inTurn {
                await RestCard.show(state)
                call.resolve()
            }
        }
    }

    @objc func endRest(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve()
            return
        }
        DispatchQueue.main.async {
            RestCard.inTurn {
                await RestCard.end()
                call.resolve()
            }
        }
    }

    /// The countdown reached zero. With the phone locked the card stays, to say so.
    @objc func restOver(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve()
            return
        }
        DispatchQueue.main.async {
            RestCard.inTurn {
                if UIApplication.shared.applicationState == .active { await RestCard.endIfOver() }
                call.resolve()
            }
        }
    }

    /// What was tapped on the card: {skipped} or {startsAt, endsAt}, once. Nothing: {}.
    @objc func takeRestChange(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.resolve()
            return
        }
        DispatchQueue.main.async {
            RestCard.inTurn {
                let change = RestCard.change
                RestCard.change = nil
                switch change {
                case .skipped: call.resolve(["skipped": true])
                case let .moved(from, to): call.resolve(["startsAt": from.timeIntervalSince1970 * 1000, "endsAt": to.timeIntervalSince1970 * 1000])
                case nil: call.resolve()
                }
            }
        }
    }

    /// Only "adult" (18 and up), "teen" (16 and 17), "under" or "unknown" leaves this function, never an age.
    /// An older iPhone, a refusal or an error is "unknown".
    @objc func age(_ call: CAPPluginCall) {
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
            if let response = try? await AgeRangeService.shared.requestAgeRange(ageGates: 16, 18, in: screen),
               case let .sharing(range) = response {
                if let lowest = range.lowerBound, lowest >= 16 {
                    answer = lowest >= 18 ? "adult" : "teen"
                } else if range.upperBound != nil {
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

    /// The end of a rest. `.playback` is heard in silent mode; `.duckOthers` lowers
    /// other apps' music while it sounds instead of stopping it.
    @objc func chime(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let file = Bundle.main.url(forResource: "rest-chime", withExtension: "wav", subdirectory: "public") else {
                call.reject("No chime in the app")
                return
            }
            do {
                let audio = AVAudioSession.sharedInstance()
                try audio.setCategory(.playback, mode: .default, options: [.duckOthers])
                try audio.setActive(true)
                let player = try AVAudioPlayer(contentsOf: file)
                player.delegate = self
                self.player = player
                guard player.play() else {
                    self.musicBack()
                    call.reject("The chime didn't play")
                    return
                }
                call.resolve()
            } catch {
                self.musicBack()
                call.reject("The chime didn't play", nil, error)
            }
        }
    }

    public func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        musicBack()
    }

    private func musicBack() {
        player = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

class SurfViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SurfPlugin())
        bridge?.registerPluginInstance(HealthPlugin())
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}
