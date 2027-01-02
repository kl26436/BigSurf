import ActivityKit
import AppIntents
import UserNotifications

// The rest timer on the lock screen and in the Dynamic Island. This file is in the app and in
// the RestTimer extension: the app starts, changes and ends the card, RestTimer draws it.
@available(iOS 16.2, *)
struct RestAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var exercise: String
        var detail: String
        var startsAt: Date
        var endsAt: Date
        // The alert at the end, so +30s can move it while the web page is asleep.
        var alertTitle: String
        var alertBody: String
        var alertSound: Bool
        // The second alert, when the rest runs long. No words: there isn't one.
        var lateTitle: String
        var lateBody: String
    }
}

@available(iOS 16.2, *)
@MainActor
enum RestCard {
    enum Change {
        case moved(from: Date, to: Date)
        case skipped
    }

    /// What was tapped on the card since the web page last asked.
    static var change: Change?
    static var onChange: (() -> Void)?
    /// phone.js gives the rest alert this id.
    private static let alertId = "1"
    private static let lateId = "2"
    private static let wayOver: TimeInterval = 120

    /// One at a time, in the order they came in.
    private static var last: Task<Void, Never>?
    @discardableResult
    static func inTurn(_ job: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let before = last
        let task = Task { @MainActor in
            await before?.value
            await job()
        }
        last = task
        return task
    }

    private static var card: Activity<RestAttributes>? {
        Activity<RestAttributes>.activities.first { $0.activityState == .active || $0.activityState == .stale }
    }

    /// iPhone marks the card stale when the rest is over, often a minute late: that's when it says Go.
    private static func content(_ state: RestAttributes.ContentState) -> ActivityContent<RestAttributes.ContentState> {
        ActivityContent(state: state, staleDate: state.endsAt)
    }

    static func show(_ state: RestAttributes.ContentState) async {
        change = nil
        if let card {
            await card.update(content(state))
        } else if ActivityAuthorizationInfo().areActivitiesEnabled {
            do {
                _ = try Activity.request(attributes: RestAttributes(), content: content(state))
            } catch {
                print("Rest card not shown: \(error)")
            }
        }
    }

    static func end() async {
        change = nil
        for card in Activity<RestAttributes>.activities {
            await card.end(nil, dismissalPolicy: .immediate)
        }
    }

    static func endIfOver() async {
        guard let card, card.content.state.endsAt <= Date() else { return }
        await end()
    }

    /// After 0:00 it's 30 seconds from now.
    static func addHalfMinute() async {
        guard let card else { return }
        var state = card.content.state
        let now = Date()
        if state.endsAt <= now {
            state.startsAt = now
            state.endsAt = now
        }
        state.endsAt += 30
        await card.update(content(state))
        await moveAlert(state)
        change = .moved(from: state.startsAt, to: state.endsAt)
        onChange?()
    }

    static func skip() async {
        await end()
        dropAlert()
        change = .skipped
        onChange?()
    }

    private static func dropAlert() {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [alertId, lateId])
        center.removeDeliveredNotifications(withIdentifiers: [alertId, lateId])
    }

    private static func moveAlert(_ state: RestAttributes.ContentState) async {
        dropAlert()
        let wait = max(1, state.endsAt.timeIntervalSinceNow)
        await plan(alertId, title: state.alertTitle, body: state.alertBody, sound: state.alertSound, after: wait)
        if !state.lateBody.isEmpty {
            await plan(lateId, title: state.lateTitle, body: state.lateBody, sound: state.alertSound, after: wait + wayOver)
        }
    }

    private static func plan(_ id: String, title: String, body: String, sound: Bool, after wait: TimeInterval) async {
        let alert = UNMutableNotificationContent()
        alert.title = title
        alert.body = body
        if sound {
            alert.sound = UNNotificationSound(named: UNNotificationSoundName("public/rest-chime.wav"))
        }
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)
        // Without permission for alerts this fails, and the card still counts down.
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: alert, trigger: trigger))
    }
}

// The card's two buttons. iPhone runs them in the app, awake or not.
@available(iOS 17.0, *)
struct AddHalfMinute: LiveActivityIntent {
    static let title: LocalizedStringResource = "Add 30 seconds"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        await RestCard.inTurn { await RestCard.addHalfMinute() }.value
        return .result()
    }
}

@available(iOS 17.0, *)
struct SkipRest: LiveActivityIntent {
    static let title: LocalizedStringResource = "Skip rest"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        await RestCard.inTurn { await RestCard.skip() }.value
        return .result()
    }
}
