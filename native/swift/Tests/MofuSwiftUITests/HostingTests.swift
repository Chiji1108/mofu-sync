#if os(iOS)
  import MofuSync
  import MofuSwiftUI
  import NotesSchema
  import SwiftUI
  import Testing
  import UIKit

  @MainActor
  private final class Renders {
    var frames = [String]()
  }

  private struct AccountRows: View {
    let account: String
    let output: Renders
    @MofuQuery(Notes.table.first()) private var note

    var body: some View {
      let text = account + "/" + (note?.title ?? ($note.isLoading ? "loading" : "missing"))
      let _ = output.frames.append(text)
      Text(text)
    }
  }

  @Test @MainActor
  func sameScreenNewAccount() async throws {
    let alice = try MofuDatabase(schema: Sync.schema, identity: "a").notebook("same")
    let bob = try MofuDatabase(schema: Sync.schema, identity: "b").notebook("same")
    try await alice.insert(NotesRow(id: "1", title: "private"), into: Notes.table)
    try await bob.insert(NotesRow(id: "1", title: "public"), into: Notes.table)
    let output = Renders()
    let host = UIHostingController(rootView: AccountRows(account: "a", output: output).mofu(alice))
    host.loadViewIfNeeded()
    host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 640)
    func render(until frame: String) async throws {
      for _ in 0..<100 {
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        _ = host.sizeThatFits(in: host.view.bounds.size)
        if output.frames.contains(frame) { return }
        try await Task.sleep(for: .milliseconds(20))
      }
      Issue.record("Expected \(frame), saw \(output.frames.suffix(10))")
    }
    try await render(until: "a/private")
    host.rootView = AccountRows(account: "b", output: output).mofu(bob)
    try await render(until: "b/public")
    try await bob.from(Notes.table).where(Notes.id.eq("1")).update(Notes.title.set("changed"))
    try await render(until: "b/changed")
    #expect(!output.frames.contains("b/private"))
  }
#endif
