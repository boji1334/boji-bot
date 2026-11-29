import ActivityKit
import SwiftUI
import WidgetKit

@main
struct BojiBotActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CompletionActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(.green)
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.isStale ? "提醒已过期" : "\(context.state.botName)已完成")
                        .lineLimit(1)
                        .font(.headline)
                    Text("轻点查看 Bot 结果")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            .widgetURL(context.state.route?.activityURL)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.title2)
                        .foregroundStyle(.green)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.isStale ? "提醒已过期" : "\(context.state.botName)已完成")
                        .font(.headline)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text("轻点查看结果")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } compactLeading: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    .accessibilityLabel("已完成")
            } compactTrailing: {
                Text(context.isStale ? "已过期" : context.state.botName)
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
                    .accessibilityLabel("\(context.state.botName)已完成")
            } minimal: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    .accessibilityLabel("\(context.state.botName)已完成")
            }
            .widgetURL(context.state.route?.activityURL)
            .keylineTint(.green)
        }
    }
}
