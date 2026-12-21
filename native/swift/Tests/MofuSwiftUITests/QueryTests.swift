import Foundation
import MofuSync
import NotesSchema
import SwiftUI
import Testing

@testable import MofuSwiftUI

#if os(iOS)
  import UIKit
#endif

private struct Frame {
  let instance: UUID
  let scope: MofuScope?
  let titles: [String]
  let first: String?
  let count: Int64
  let matches: [String]
  let filter: String
  let loading: Bool
  let status: SyncStatus
}

private struct Preview: View {
  @MofuQuery(Notes.table.all) private var notes
  @MofuQuery(Notes.table.count()) private var count
  @MofuQuery(Notes.table.first()) private var first
  @MofuQuery private var matching: [NotesRow]
  @MofuSyncStatus private var status
  @Environment(\.mofuScope) private var scope
  @State private var instance = UUID()
  let title: String
  let report: (Frame) -> Void

  init(title: String, report: @escaping (Frame) -> Void) {
    self.title = title
    self.report = report
    _matching = MofuQuery(Notes.table.where(Notes.title.eq(title)))
  }

  var body: some View {
    let _ = report(
      Frame(
        instance: instance, scope: scope, titles: notes.map(\.title), first: first?.title,
        count: count, matches: matching.map(\.title), filter: title,
        loading: $notes.isLoading || $count.isLoading || $first.isLoading || $matching.isLoading,
        status: status
      ))
    Text("\(scope?.id ?? "-") \(notes.count) \(count) \(first?.id ?? "-") \(matching.count)")
    if $matching.isLoading { ProgressView() }
    if let error = $matching.error { Text(error.localizedDescription) }
  }
}

#if os(iOS)
  // Exercise DynamicProperty.update() with real SwiftUI state reuse. A
  // test that recreates the view on account change can miss a stale frame.
  @Test @MainActor
  func everyRenderedFrameBelongsToItsAccountAndFilter() async throws {
    let a = try MofuDatabase(schema: Sync.schema, identity: "alice").notebook("common")
    let b = try MofuDatabase(schema: Sync.schema, identity: "bob").notebook("common")
    try await a.insertNotes(id: "1", title: "Alice")
    try await b.insertNotes(id: "1", title: "Bob")
    try await b.insertNotes(id: "2", title: "Bob")
    try await b.database.notebook("separate").insertNotes(id: "3", title: "Private")
    var frames: [Frame] = []
    let record: (Frame) -> Void = { frames.append($0) }
    let host = UIHostingController(rootView: Preview(title: "Alice", report: record).mofu(a))
    host.view.frame = CGRect(x: 0, y: 0, width: 300, height: 300)

    func render(_ scope: MofuScope, _ filter: String, _ expected: [String]) async throws {
      let count = scope == a ? 1 : 2
      let start = frames.count
      host.rootView = Preview(title: filter, report: record).mofu(scope)
      try await eventually {
        // The test bundle has no window. Force evaluation of the same tree.
        _ = host.sizeThatFits(in: host.view.bounds.size)
        guard frames.count > start, let last = frames.last else { return false }
        return last.scope == scope && last.filter == filter && !last.loading && last.matches == expected
          && last.count == Int64(count) && last.first != nil && last.titles.count == count
      }
      #expect(frames[start...].allSatisfy { $0.scope == scope && $0.filter == filter })
    }
    try await render(a, "Alice", ["Alice"])
    try await render(b, "Alice", [])
    try await render(b, "Bob", ["Bob", "Bob"])
    try await render(a, "Bob", [])

    #expect(Set(frames.map(\.instance)).count == 1)
    for frame in frames {
      let allowed = frame.scope == a ? "Alice" : "Bob"
      #expect(frame.scope != nil)
      #expect(frame.status == .idle)
      #expect(frame.count == 0 || frame.count == (frame.scope == a ? 1 : 2))
      #expect(frame.titles.allSatisfy { $0 == allowed })
      #expect(frame.first == nil || frame.first == allowed)
      #expect(frame.matches.allSatisfy { $0 == allowed && $0 == frame.filter })
    }
  }
#endif

@MainActor
private func eventually(_ ready: () -> Bool) async throws {
  for _ in 0..<200 {
    if ready() { return }
    try await Task.sleep(for: .milliseconds(10))
  }
  throw MofuError.value("Timed out waiting for query")
}

@Test @MainActor
func changesToRequestScopeOrFileHideThePreviousAccountBeforeTheNextRead() async throws {
  let alice = try MofuDatabase(schema: Sync.schema, identity: "alice")
  let bob = try MofuDatabase(schema: Sync.schema, identity: "bob")
  let a = try alice.notebook("common")
  let b = try bob.notebook("common")
  let other = try bob.notebook("other")
  try await a.insert(NotesRow(id: "1", title: "Alice"), into: Notes.table)
  try await b.insert(NotesRow(id: "1", title: "Bob"), into: Notes.table)
  try await other.insert(NotesRow(id: "2", title: "Other"), into: Notes.table)

  let observer = QueryObserver<[NotesRow]>()
  observer.observe(Notes.table.all, database: alice, scope: a)
  try await eventually { observer.state.value?.first?.title == "Alice" }
  observer.observe(Notes.table.all, database: bob, scope: b)
  #expect(observer.state.isLoading)
  #expect(observer.state.value == nil)
  try await eventually { observer.state.value?.first?.title == "Bob" }
  observer.observe(Notes.table.all, database: bob, scope: other)
  #expect(observer.state.isLoading)
  try await eventually { observer.state.value?.first?.title == "Other" }
  observer.observe(Notes.table.where(Notes.starred.eq(true)), database: bob, scope: other)
  #expect(observer.state.isLoading)
  try await eventually { observer.state.value == [] }
  observer.observe(Notes.table.all, database: alice, scope: a)
  observer.observe(Notes.table.all, database: nil, scope: nil)
  await Task.yield()
  #expect(observer.state.error != nil)
  #expect(observer.state.value == nil)
}

@Test @MainActor
func queryCleanupAndFailure() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let scope = try db.notebook("team")
  var observer: QueryObserver<Int64>? = QueryObserver()
  observer?.observe(Preferences.table.count(), database: db, scope: scope)
  try await eventually { observer?.state.error != nil }
  observer?.observe(Preferences.table.count(), database: db, scope: nil)
  try await eventually { observer?.state.value == 0 }
  let released = { [weak observer] in observer == nil }
  observer = nil
  try await eventually(released)
}
