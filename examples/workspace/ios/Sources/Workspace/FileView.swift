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
// and are with everyone in a moment. The bytes follow, and until they
// reach the server this device alone has them.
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
  // The file in this device's store, once it is there.
  @State var source: URL?

  var body: some View {
    Group {
      if let source, row.kind == "image" {
        // The platform's own loader, or the app's: Mofu says where the bytes are, and shows nothing.
        AsyncImage(url: source) { image in image.resizable().scaledToFit() } placeholder: { ProgressView() }
      } else if let source, row.kind == "video" {
        VideoPlayer(player: AVPlayer(url: source))
      } else {
        // The row is here before its bytes are.
        Text("A file on its way…")
      }
    }
    // An attachment never changes: its id says all of it.
    .task(id: row.file.id) { await follow() }
  }

  func follow() async {
    guard let workspace = try? await mofu.open(row.workspace) else { return }
    // Goes on until the view is gone: the bytes may reach the server while it is on screen.
    for await location in workspace.attachments.location(row.file) {
      switch location {
      case .device(let url): source = url
      // `AsyncImage` takes a URL and no headers, so the file is brought here. `location` says when it is.
      // Where that fails, `location` says again where it is once the device is back online.
      case .server: _ = try? await workspace.attachments.download(row.file)
      case .pending, .nowhere: source = nil
      }
    }
  }
}
