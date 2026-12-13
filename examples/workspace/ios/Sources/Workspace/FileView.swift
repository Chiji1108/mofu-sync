import AVKit
import MofuSQLiteData
import SQLiteData
import SwiftUI

// What the app keeps of a photo or a video beside its bytes.
struct Media: Codable, Sendable {
  var width: Int?
  var height: Int?
  var seconds: Double?
}

// A message with a photo. The rows are written at once, as any rows are,
// and are with everyone in a moment. The bytes follow: the reference is
// sent when they are stored, and until then this device alone has it.
func sendPhoto(_ photo: URL, size: CGSize) async throws {
  @Dependency(\.defaultDatabase) var database
  @Dependency(\.defaultMofu) var mofu
  let workspace = try await mofu.open("workspaces/design-team")
  // Copied into this device's store and hashed. Nothing waits for the server.
  let file = try await workspace.attachments.create(
    from: photo,
    type: "image/jpeg",
    name: photo.lastPathComponent,
    app: Media(width: Int(size.width), height: Int(size.height))
  )
  let messageID = UUID().uuidString
  try await database.write { db in
    try Message.insert {
      Message(id: messageID, workspace: "workspaces/design-team", channelID: "development", author: "bob", body: "")
    }
    .execute(db)
    try File.insert {
      File(id: UUID().uuidString, workspace: "workspaces/design-team", messageID: messageID, kind: "image", file: file)
    }
    .execute(db)
  }
}

struct FileView: View {
  let row: File
  @Dependency(\.defaultMofu) var mofu
  // A file in this device's store, or a URL the server gives for a few minutes.
  @State var source: URL?

  var body: some View {
    Group {
      if let source, row.kind == "image" {
        // The platform's own loader, or the app's: Mofu says where the bytes are, and shows nothing.
        AsyncImage(url: source) { image in image.resizable().scaledToFit() } placeholder: { ProgressView() }
      } else if let source, row.kind == "video" {
        // The player reads from the URL as it plays, a range at a time.
        VideoPlayer(player: AVPlayer(url: source))
      } else {
        // The row is here before its bytes are.
        Text("A file on its way…")
      }
    }
    // An attachment never changes: its id says all of it.
    .task(id: row.file?.id) { await locate() }
  }

  func locate() async {
    guard let file = row.file, let workspace = try? await mofu.open(row.workspace) else { return }
    switch await workspace.attachments.locate(file) {
    case .device(let url): source = url
    case .server(let url, _): source = url
    case .nowhere: source = nil
    }
  }
}
