import Foundation

/// A marker belongs to one database location. It is a copy detector, never
/// an installation credential. Only the main app creates or replaces a binding.
struct Replica {
  let url: URL

  private func read() throws -> String? {
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let bytes = try handle.read(upToCount: 44) ?? Data()
      guard bytes.count == 43, let value = String(data: bytes, encoding: .utf8),
        value.hasPrefix("mofu:1:"), let token = UUID(uuidString: String(value.dropFirst(7))),
        value == "mofu:1:" + token.uuidString.lowercased()
      else { throw MofuError.unavailable("Invalid replica marker. Verify its path or restore the original marker.") }
      return value
    } catch CocoaError.fileReadNoSuchFile, CocoaError.fileNoSuchFile {
      return nil
    }
  }

  func checkShared(_ db: SQLite) throws {
    let expected = try db.run("SELECT marker FROM mofu_replica").first?["marker"].string
    guard let expected, try read() == expected else { throw MofuError.replicaChanged }
  }

  /// Called with SQLite's write lock held. An interrupted initial setup
  /// can leave a valid file but no binding. The next open can reuse it.
  func bind(_ db: SQLite, recover: Bool, reset: () throws -> Void) throws {
    let expected = try db.run("SELECT marker FROM mofu_replica").first?["marker"].string
    let actual = try read()
    if let expected {
      if expected == actual { return }
      guard recover else { throw MofuError.replicaChanged }
    }
    let value = actual ?? "mofu:1:" + UUID().uuidString.lowercased()
    if actual == nil { try Data(value.utf8).write(to: url, options: .withoutOverwriting) }
    var file = url
    var flags = URLResourceValues()
    flags.isExcludedFromBackup = true
    try file.setResourceValues(flags)
    if expected != nil { try reset() }
    try db.run("INSERT OR REPLACE INTO mofu_replica VALUES(1,?)", [.text(value)])
  }
}
