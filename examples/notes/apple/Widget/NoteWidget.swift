import SwiftUI
import WidgetKit

struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> NoteEntry { NoteEntry() }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (NoteEntry) -> Void) {
    Task { completion(await NoteEntry.current()) }
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<NoteEntry>) -> Void) {
    Task { completion(await NoteEntry.current().timeline()) }
  }
}

@main
struct NoteWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: Notebook.widgetKind, provider: Provider()) { entry in
      VStack(alignment: .leading) {
        if let note = entry.note {
          Text(note.title).font(.headline)
          Button(intent: Count()) {
            Label("\(note.views)", systemImage: "plus.circle.fill")
          }
          .font(.title.bold())
        } else {
          Text("Open Notes to get started")
        }
      }
      .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Mofu Notes")
    .description("Count a visit even while offline.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}
