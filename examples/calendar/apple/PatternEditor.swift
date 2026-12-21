import CalendarSchema
import MofuSwiftUI
import MofuSync
import SwiftUI

/// The presenting view keys this state by both the actor and the row.
struct PatternEditor: View {
  @StateObject private var draft: MofuDraft<PatternsRow>
  @MofuQuery private var status: MofuRecordStatus
  @MofuSyncStatus private var connection

  init(pattern: PatternsRow, account: MofuScope) {
    _draft = StateObject(wrappedValue: MofuDraft(pattern, in: Patterns.table, scope: account))
    _status = MofuQuery(wrappedValue: .empty, Patterns.table.status(Patterns.key(id: pattern.id)))
  }

  var body: some View {
    Form {
      TextField("Name", text: draft.binding(\.label))
      if let error = draft.error { Text(error.localizedDescription) }
      if let error = $status.error { Text(error.localizedDescription) }
      if connection == .offline { Text("Offline") }
      if status.pending > 0 { Text("Waiting to send") }
      ForEach(status.failures) { failure in
        Text(failure.reason ?? "Could not confirm the change")
      }
      Button("Save") { Task { try? await draft.save() } }
        .disabled(!draft.hasChanges || draft.isSaving)
      Button("Cancel") { draft.cancel() }
        .disabled(draft.isSaving)
    }
  }
}
