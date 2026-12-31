import ActivityKit
import SwiftUI
import WidgetKit

@main
struct RestTimerBundle: WidgetBundle {
    var body: some Widget {
        RestTimer()
    }
}

// styles/tokens.generated.css
private extension Color {
    static let navy = Color(red: 5 / 255, green: 15 / 255, blue: 28 / 255)
    static let button = Color(red: 19 / 255, green: 36 / 255, blue: 58 / 255)
    static let teal = Color(red: 31 / 255, green: 169 / 255, blue: 181 / 255)
    static let go = Color(red: 54 / 255, green: 196 / 255, blue: 107 / 255)
    static let foam = Color(red: 238 / 255, green: 243 / 255, blue: 242 / 255)
    static let mist = Color(red: 181 / 255, green: 195 / 255, blue: 207 / 255)
}

struct RestTimer: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RestAttributes.self) { context in
            VStack(spacing: 12) {
                Head(state: context.state, over: context.isStale)
                Rest(state: context.state, over: context.isStale)
            }
            .padding(16)
            .activityBackgroundTint(.navy)
            .activitySystemActionForegroundColor(.foam)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 12) {
                        Head(state: context.state, over: context.isStale)
                        Rest(state: context.state, over: context.isStale)
                    }
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                Mark(size: 22)
            } compactTrailing: {
                Countdown(state: context.state, over: context.isStale)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(context.isStale ? Color.go : Color.teal)
                    .frame(width: 44)
            } minimal: {
                Countdown(state: context.state, over: context.isStale)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(context.isStale ? Color.go : Color.teal)
            }
            .keylineTint(.teal)
        }
    }
}

private struct Mark: View {
    let size: CGFloat

    var body: some View {
        Image("Mark")
            .resizable()
            .frame(width: size, height: size)
            .accessibilityLabel("Big Surf Fit")
    }
}

/// Stops at 0:00, then says Go once iPhone redraws the card.
private struct Countdown: View {
    let state: RestAttributes.ContentState
    let over: Bool

    var body: some View {
        Group {
            if over {
                Text("Go")
            } else {
                Text(timerInterval: state.startsAt...max(state.startsAt, state.endsAt), countsDown: true, showsHours: false)
            }
        }
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .multilineTextAlignment(.trailing)
    }
}

private struct Head: View {
    let state: RestAttributes.ContentState
    let over: Bool

    var body: some View {
        HStack(spacing: 10) {
            Mark(size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(state.exercise)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.foam)
                if !state.detail.isEmpty {
                    Text(state.detail)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.mist)
                }
            }
            .lineLimit(1)
            Spacer(minLength: 8)
            Countdown(state: state, over: over)
                .font(.system(size: 38, weight: .heavy).width(.condensed))
                .foregroundStyle(over ? Color.go : Color.foam)
                .frame(width: 92, alignment: .trailing)
        }
    }
}

private struct Rest: View {
    let state: RestAttributes.ContentState
    let over: Bool

    var body: some View {
        if over {
            ProgressView(value: 1).tint(.go)
        } else {
            ProgressView(timerInterval: state.startsAt...max(state.startsAt, state.endsAt), countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .tint(.teal)
        }
        if #available(iOS 17.0, *) {
            HStack(spacing: 10) {
                Button(intent: AddHalfMinute()) { label("+30s") }
                    .accessibilityLabel("Add 30 seconds")
                Button(intent: SkipRest()) { label(over ? "Dismiss" : "Skip") }
                    .accessibilityLabel(over ? "Dismiss" : "Skip rest")
            }
            .buttonStyle(.plain)
        }
    }

    private func label(_ words: String) -> some View {
        Text(words)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(Color.foam)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Color.button, in: Capsule())
    }
}
