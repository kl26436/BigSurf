import AVFoundation
import AuthenticationServices
import Capacitor
import DeclaredAgeRange

// What no ready-made plugin does the way we need: Apple's age question, another
// company's sign-in page that comes back to the app, and a chime over music.
@objc(SurfPlugin)
public class SurfPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding, AVAudioPlayerDelegate {
    public let identifier = "SurfPlugin"
    public let jsName = "Surf"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "age", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signInPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "chime", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?
    private var player: AVAudioPlayer?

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
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}
