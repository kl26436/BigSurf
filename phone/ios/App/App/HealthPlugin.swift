import Capacitor
import HealthKit

// Apple Health: the workout while it's going (iOS 26), saving and removing it, heart rate,
// calories and weigh-ins. What to save and when is decided in js/core/features/health.js.
// Times are milliseconds since 1970, as JavaScript counts them.
@objc(HealthPlugin)
public class HealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HealthPlugin"
    public let jsName = "Health"
    public let pluginMethods: [CAPPluginMethod] = [
        "state", "ask", "heart", "start", "reattach", "discard", "finish", "numbers",
        "saved", "save", "remove", "covered", "cardio", "weighIns", "keepAnchor"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// Runs the work and answers with what it gives, or with its error.
    private func answer(_ call: CAPPluginCall, _ work: @escaping @MainActor () async throws -> [String: Any]) {
        Task { @MainActor in
            do { call.resolve(try await work()) } catch { call.reject(error.localizedDescription, nil, error) }
        }
    }

    private func answerInTurn(_ call: CAPPluginCall, _ work: @escaping @MainActor () async throws -> [String: Any]) {
        Task { @MainActor in
            Health.inTurn {
                do { call.resolve(try await work()) } catch { call.reject(error.localizedDescription, nil, error) }
            }
        }
    }

    @objc func state(_ call: CAPPluginCall) {
        answer(call) {
            // `more`: something to read that Apple hasn't asked about yet.
            guard HKHealthStore.isHealthDataAvailable() else { return Health.state }
            let asked = try await Health.store.statusForAuthorizationRequest(toShare: [.workoutType()], read: Health.toRead)
            return Health.state.merging(["more": asked == .shouldRequest]) { $1 }
        }
    }

    @objc func ask(_ call: CAPPluginCall) {
        answer(call) {
            try await Health.store.requestAuthorization(toShare: [.workoutType()], read: Health.toRead)
            return Health.state
        }
    }

    @objc func heart(_ call: CAPPluginCall) {
        answer(call) {
            guard let bpm = await Health.heartNow() else { return [:] }
            return ["bpm": bpm]
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        answerInTurn(call) {
            guard #available(iOS 26.0, *) else { return ["live": false] }
            try await LiveWorkout.start(id: try call.text("id"), at: try call.time("startsAt"))
            return ["live": true]
        }
    }

    @objc func reattach(_ call: CAPPluginCall) {
        answerInTurn(call) {
            guard #available(iOS 26.0, *) else { return ["live": false] }
            return ["live": await LiveWorkout.find(id: try call.text("id")) != nil]
        }
    }

    @objc func discard(_ call: CAPPluginCall) {
        answerInTurn(call) {
            if #available(iOS 26.0, *) { await LiveWorkout.discard() }
            return [:]
        }
    }

    @objc func finish(_ call: CAPPluginCall) {
        answerInTurn(call) {
            let workout = try OurWorkout(call)
            if try await Health.savedByAnother(workout.startsAt, workout.endsAt) {
                if #available(iOS 26.0, *) { await LiveWorkout.discard() }
                return ["other": true]
            }
            if #available(iOS 26.0, *) {
                // A workout that ended long ago (Finish was forgotten) can't be cut short: save it plainly.
                if workout.endsAt.timeIntervalSinceNow > -120, let live = await LiveWorkout.find(id: workout.id) {
                    do {
                        try await live.finish(workout)
                    } catch {
                        CAPLog.print("Saving the live workout failed: \(error)")
                        await LiveWorkout.discard()
                    }
                } else {
                    await LiveWorkout.discard()
                }
            }
            // Apple has said "saved" when nothing was, so look for it.
            if try await Health.ours(id: workout.id) == nil { try await Health.save(workout) }
            return ["saved": try await Health.ours(id: workout.id) != nil]
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        answerInTurn(call) {
            let workout = try OurWorkout(call)
            if call.getBool("again") != true, try await Health.savedByAnother(workout.startsAt, workout.endsAt) { return ["other": true] }
            try await Health.save(workout)
            return ["saved": try await Health.ours(id: workout.id) != nil]
        }
    }

    @objc func saved(_ call: CAPPluginCall) {
        answer(call) {
            let account = HKQuery.predicateForObjects(withMetadataKey: Health.account, allowedValues: [try call.text("uid")])
            let since = HKQuery.predicateForSamples(withStart: try call.time("since"), end: nil)
            let found = try await Health.workouts(NSCompoundPredicate(andPredicateWithSubpredicates: [account, since, Health.fromUs]))
            return ["workouts": found.compactMap { workout -> [String: Any]? in
                guard let id = workout.metadata?[HKMetadataKeySyncIdentifier] as? String else { return nil }
                let version = (workout.metadata?[HKMetadataKeySyncVersion] as? NSNumber)?.intValue ?? 1
                return ["id": id, "version": version, "startsAt": workout.startDate.ms, "endsAt": workout.endDate.ms]
            }]
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        answerInTurn(call) {
            _ = try await Health.store.deleteObjects(of: HKObjectType.workoutType(), predicate: Health.ourId(try call.text("id")))
            return [:]
        }
    }

    @objc func covered(_ call: CAPPluginCall) {
        answer(call) { ["covered": try await Health.savedByAnother(try call.time("startsAt"), try call.time("endsAt"))] }
    }

    /// Workouts other apps saved, such as walks from the watch.
    @objc func cardio(_ call: CAPPluginCall) {
        answer(call) {
            let time = HKQuery.predicateForSamples(withStart: try call.time("startsAt"), end: try call.time("endsAt"))
            return ["workouts": try await Health.workouts(time).filter { !Health.isOurs($0) }.map { Health.cardio($0) }]
        }
    }

    @objc func numbers(_ call: CAPPluginCall) {
        answer(call) { try await Health.numbers(id: call.getString("id"), try call.time("startsAt"), try call.time("endsAt")) }
    }

    @objc func weighIns(_ call: CAPPluginCall) {
        answer(call) {
            let kept = UserDefaults.standard.string(forKey: Health.anchorKey(try call.text("uid"))).flatMap { Data(base64Encoded: $0) }
            let anchor = try kept.flatMap { try NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0) }
            let new = try await HKAnchoredObjectQueryDescriptor(predicates: [.quantitySample(type: Health.bodyMass)], anchor: anchor).result(for: Health.store)
            return [
                "samples": new.addedSamples.map { sample -> [String: Any] in
                    ["id": sample.uuid.uuidString, "at": sample.startDate.ms, "kg": sample.quantity.doubleValue(for: .gramUnit(with: .kilo)), "from": sample.sourceRevision.source.name]
                },
                "gone": new.deletedObjects.map { $0.uuid.uuidString },
                "anchor": try NSKeyedArchiver.archivedData(withRootObject: new.newAnchor, requiringSecureCoding: true).base64EncodedString()
            ]
        }
    }

    /// Only once the weigh-ins are saved, so none is lost in between. Empty: start over.
    @objc func keepAnchor(_ call: CAPPluginCall) {
        answer(call) {
            let anchor = call.getString("anchor") ?? ""
            UserDefaults.standard.set(anchor.isEmpty ? nil : anchor, forKey: Health.anchorKey(try call.text("uid")))
            return [:]
        }
    }
}

private struct Missing: LocalizedError {
    let name: String
    var errorDescription: String? { "\(name) is needed" }
}

private extension CAPPluginCall {
    func text(_ name: String) throws -> String {
        guard let value = getString(name), !value.isEmpty else { throw Missing(name: name) }
        return value
    }
    func time(_ name: String) throws -> Date {
        guard let value = getDouble(name) else { throw Missing(name: name) }
        return Date(timeIntervalSince1970: value / 1000)
    }
}

private extension Date {
    var ms: Double { (timeIntervalSince1970 * 1000).rounded() }
}

/// A finished workout of ours. Health replaces the one with the same id when the version is higher.
struct OurWorkout {
    let id: String
    let startsAt: Date
    let endsAt: Date
    let metadata: [String: Any]

    init(_ call: CAPPluginCall) throws {
        id = try call.text("id")
        startsAt = try call.time("startsAt")
        endsAt = min(try call.time("endsAt"), Date())
        metadata = [
            HKMetadataKeySyncIdentifier: id, HKMetadataKeySyncVersion: call.getInt("version") ?? 1,
            HKMetadataKeyIndoorWorkout: true, Health.account: try call.text("uid")
        ]
    }
}

@MainActor
enum Health {
    nonisolated static let store = HKHealthStore()
    nonisolated static let heartRate = HKQuantityType(.heartRate)
    nonisolated static let energy = HKQuantityType(.activeEnergyBurned)
    nonisolated static let bodyMass = HKQuantityType(.bodyMass)
    /// Whose workout it is: two people can use one phone.
    nonisolated static let account = "BigSurfAccount"
    nonisolated static let onFoot = HKQuantityType(.distanceWalkingRunning)
    nonisolated static let byBike = HKQuantityType(.distanceCycling)
    nonisolated static var toRead: Set<HKObjectType> { [.workoutType(), heartRate, energy, bodyMass, onFoot, byBike] }
    nonisolated static let perMinute = HKUnit.count().unitDivided(by: .minute())
    nonisolated static func anchorKey(_ uid: String) -> String { "health-weigh-ins-\(uid)" }

    static var configuration: HKWorkoutConfiguration {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        return configuration
    }

    static var fromUs: NSPredicate { HKQuery.predicateForObjects(from: .default()) }
    static func ourId(_ id: String) -> NSPredicate {
        NSCompoundPredicate(andPredicateWithSubpredicates: [fromUs, HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeySyncIdentifier, allowedValues: [id])])
    }

    /// Starting, finishing and discarding never overlap.
    private static var last: Task<Void, Never>?
    static func inTurn(_ work: @escaping @MainActor () async -> Void) {
        let before = last
        last = Task { @MainActor in
            await before?.value
            await work()
        }
    }

    /// Reading can be refused too, but Apple doesn't tell an app that.
    static var state: [String: Any] {
        guard HKHealthStore.isHealthDataAvailable() else { return ["available": false, "write": "off"] }
        switch store.authorizationStatus(for: .workoutType()) {
        case .sharingAuthorized: return ["available": true, "write": "on"]
        case .sharingDenied: return ["available": true, "write": "off"]
        default: return ["available": true, "write": "ask"]
        }
    }

    static func workouts(_ predicate: NSPredicate) async throws -> [HKWorkout] {
        try await HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [SortDescriptor(\.startDate)]).result(for: store)
    }

    /// Also Surf TEST's in Big Surf and the other way round: two apps to Apple, one to the person.
    static func isOurs(_ workout: HKWorkout) -> Bool {
        workout.sourceRevision.source.bundleIdentifier.hasPrefix("fit.bigsurf.app")
    }

    /// What js/core/features/cardio.js reads. Only what was measured is in it.
    static func cardio(_ workout: HKWorkout) -> [String: Any] {
        var out: [String: Any] = [
            "id": workout.uuid.uuidString, "kind": kind(workout), "startsAt": workout.startDate.ms, "endsAt": workout.endDate.ms,
            "minutes": workout.duration / 60, "from": workout.sourceRevision.source.name,
            "watch": workout.sourceRevision.productType?.hasPrefix("Watch") == true
        ]
        if let far = (workout.statistics(for: onFoot) ?? workout.statistics(for: byBike))?.sumQuantity() { out["meters"] = far.doubleValue(for: .meter()) }
        if let average = workout.statistics(for: heartRate)?.averageQuantity() { out["average"] = Int(average.doubleValue(for: perMinute).rounded()) }
        if let calories = workout.statistics(for: energy)?.sumQuantity() { out["calories"] = Int(calories.doubleValue(for: .kilocalorie()).rounded()) }
        return out
    }

    private static func kind(_ workout: HKWorkout) -> String {
        let indoor = workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool
        func place(_ any: String, _ outdoors: String, _ indoors: String) -> String { indoor.map { $0 ? indoors : outdoors } ?? any }
        switch workout.workoutActivityType {
        case .walking: return place("walk", "outdoorWalk", "indoorWalk")
        case .running: return place("run", "outdoorRun", "indoorRun")
        case .cycling: return place("ride", "outdoorRide", "indoorRide")
        case .hiking: return "hike"
        case .stairClimbing, .stairs, .stepTraining: return "stairs"
        case .elliptical: return "elliptical"
        case .rowing: return "row"
        case .swimming: return "swim"
        case .highIntensityIntervalTraining: return "intervals"
        case .jumpRope: return "jumpRope"
        case .yoga: return "yoga"
        case .pilates: return "pilates"
        case .coreTraining: return "core"
        case .traditionalStrengthTraining, .functionalStrengthTraining: return "strength"
        case .basketball, .soccer, .tennis, .pickleball, .golf, .baseball, .softball, .volleyball, .americanFootball, .hockey, .badminton, .racquetball, .squash, .tableTennis:
            return "sport"
        default: return "other"
        }
    }

    static func ours(id: String) async throws -> HKWorkout? { try await workouts(ourId(id)).last }

    /// Another app, such as Workout on the watch, saved at least nine tenths of this time as one workout.
    static func savedByAnother(_ from: Date, _ to: Date) async throws -> Bool {
        let length = to.timeIntervalSince(from)
        guard length > 0 else { return false }
        return try await workouts(HKQuery.predicateForSamples(withStart: from, end: to)).contains { workout in
            guard workout.sourceRevision.source != HKSource.default() else { return false }
            return min(workout.endDate, to).timeIntervalSince(max(workout.startDate, from)) >= 0.9 * length
        }
    }

    /// Without the live workout: an older iPhone, a changed time, or one that wasn't saved.
    static func save(_ workout: OurWorkout) async throws {
        let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: .local())
        try await builder.beginCollection(at: workout.startsAt)
        try await builder.addMetadata(workout.metadata)
        try await builder.endCollection(at: workout.endsAt)
        _ = try await builder.finishWorkout()
    }

    /// Whatever measured it last, AirPods or watch, if that's no more than half a minute ago.
    static func heartNow() async -> Int? {
        var newest: (at: Date, bpm: Double)?
        let recent = HKQuery.predicateForSamples(withStart: Date(timeIntervalSinceNow: -30), end: nil)
        let query = HKSampleQueryDescriptor(predicates: [.quantitySample(type: heartRate, predicate: recent)], sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)], limit: 1)
        if let sample = try? await query.result(for: store).first {
            let quantity = (sample as? HKDiscreteQuantitySample)?.mostRecentQuantity ?? sample.quantity
            newest = (sample.endDate, quantity.doubleValue(for: perMinute))
        }
        if #available(iOS 26.0, *), let live = LiveWorkout.current?.heart, live.at > (newest?.at ?? .distantPast) { newest = live }
        guard let newest, newest.at.timeIntervalSinceNow > -30 else { return nil }
        return Int(newest.bpm.rounded())
    }

    /// Calories as the Fitness app shows them: the saved workout's own, else what was measured in that time.
    /// No heart rate when it was hardly measured: one or two readings aren't the workout's average.
    static func numbers(id: String?, _ from: Date, _ to: Date) async throws -> [String: Any] {
        let time = HKQuery.predicateForSamples(withStart: from, end: to, options: .strictStartDate)
        var out: [String: Any] = [:]
        var burned: HKQuantity?
        if let id { burned = try? await ours(id: id)?.statistics(for: energy)?.sumQuantity() }
        if burned == nil {
            burned = try? await HKStatisticsQueryDescriptor(predicate: .quantitySample(type: energy, predicate: time), options: .cumulativeSum).result(for: store)?.sumQuantity()
        }
        if let calories = burned.map({ Int($0.doubleValue(for: .kilocalorie()).rounded()) }), calories > 0 { out["calories"] = calories }
        let some = try await HKSampleQueryDescriptor(predicates: [.quantitySample(type: heartRate, predicate: time)], sortDescriptors: [], limit: 50).result(for: store)
        guard some.reduce(0, { $0 + $1.count }) >= 3 else { return out }
        let beats = try await HKStatisticsQueryDescriptor(predicate: .quantitySample(type: heartRate, predicate: time), options: [.discreteAverage, .discreteMax]).result(for: store)
        if let average = beats?.averageQuantity() { out["average"] = Int(average.doubleValue(for: perMinute).rounded()) }
        if let highest = beats?.maximumQuantity() { out["highest"] = Int(highest.doubleValue(for: perMinute).rounded()) }
        return out
    }
}

/// The workout while it's going. It keeps running when the heart rate moves from the watch to AirPods and back.
@available(iOS 26.0, *)
@MainActor
final class LiveWorkout {
    private(set) static var current: LiveWorkout?
    /// Kept on the phone, to know whose workout iPhone hands back after a crash.
    private static let idKey = "health-live-workout"

    private let id: String
    private let session: HKWorkoutSession
    private let builder: HKLiveWorkoutBuilder

    private init(id: String, session: HKWorkoutSession) {
        self.id = id
        self.session = session
        builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: Health.store, workoutConfiguration: session.workoutConfiguration)
    }

    private var isOn: Bool { session.state == .running || session.state == .paused }

    var heart: (at: Date, bpm: Double)? {
        guard let now = builder.statistics(for: Health.heartRate), let bpm = now.mostRecentQuantity(),
              let at = now.mostRecentQuantityDateInterval()?.end else { return nil }
        return (at, bpm.doubleValue(for: Health.perMinute))
    }

    static func start(id: String, at: Date) async throws {
        if await find(id: id) != nil { return }
        await discard()
        let live = LiveWorkout(id: id, session: try HKWorkoutSession(healthStore: Health.store, configuration: Health.configuration))
        current = live
        UserDefaults.standard.set(id, forKey: idKey)
        do {
            let from = min(at, Date())
            live.session.startActivity(with: from)
            try await live.builder.beginCollection(at: from)
        } catch {
            await discard()
            throw error
        }
    }

    /// The running one with this id, also when the app was closed in between.
    static func find(id: String) async -> LiveWorkout? {
        if current == nil { await recover() }
        guard let live = current, live.id == id, live.isOn else { return nil }
        return live
    }

    private static func recover() async {
        guard let id = UserDefaults.standard.string(forKey: idKey) else { return }
        guard let session = try? await Health.store.recoverActiveWorkoutSession() else {
            UserDefaults.standard.removeObject(forKey: idKey)
            return
        }
        current = LiveWorkout(id: id, session: session)
    }

    static func discard() async {
        if current == nil { await recover() }
        guard let live = current else { return }
        live.session.end()
        live.builder.discardWorkout()
        forget()
    }

    private static func forget() {
        current = nil
        UserDefaults.standard.removeObject(forKey: idKey)
    }

    func finish(_ workout: OurWorkout) async throws {
        session.stopActivity(with: workout.endsAt)
        // The last readings come in while it stops. Three seconds is plenty.
        for _ in 0..<30 where session.state != .stopped { try await Task.sleep(nanoseconds: 100_000_000) }
        try await builder.addMetadata(workout.metadata)
        try await builder.endCollection(at: workout.endsAt)
        _ = try await builder.finishWorkout()
        session.end()
        Self.forget()
    }
}
