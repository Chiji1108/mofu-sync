import Foundation

private let partBytes = 8_388_608

/// A missing object (or access to it) differs from an upload in progress.
public enum MofuAttachmentError: Error, Equatable, Sendable {
  case pending, unavailable, exceedsLimit
}

public struct MofuUpload: Equatable, Sendable, Identifiable {
  public enum Rejection: String, Sendable { case tooLarge, idTaken, restored }
  public let id: String
  public let size: Int64
  public let rejected: Rejection?
  public var sent: Int64 { min(size, Int64(marks.count) * Int64(partBytes)) }
  fileprivate let type: String
  fileprivate let upload: String?
  fileprivate let marks: [String]

  fileprivate init(_ row: MofuRow) throws {
    id = try String.read(row["id"])
    size = try Int64.read(row["size"])
    type = try String.read(row["type"])
    upload = row["upload"].string
    marks = try JSONDecoder().decode([String].self, from: Data(String.read(row["marks"]).utf8))
    rejected = Rejection(rawValue: try String.read(row["state"]))
  }
}

private func validFileID(_ value: String) -> Bool {
  value.utf8.count == 32 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

extension MofuAttachment {
  fileprivate func check(limit: Int64) throws {
    guard validFileID(id), size > 0, size <= 83_886_080_000, try jsonString(self).utf8.count <= 4096 else {
      throw MofuError.value("Expected a nonempty attachment with a valid reference of at most 4096 bytes.")
    }
    guard size <= limit, Int(exactly: size) != nil else { throw MofuAttachmentError.exceedsLimit }
  }
}

extension MofuTransaction {
  /// Include this and the row that references the file in one scope.write.
  public func createAttachment(
    _ data: Data, type: String = "application/octet-stream", name: String? = nil,
    meta: JSONValue? = nil
  ) throws -> MofuAttachment {
    guard let scope else { throw MofuError.value("Create attachments within an actor scope.") }
    let file = MofuAttachment(
      id: UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
      size: Int64(data.count), type: type.isEmpty ? "application/octet-stream" : type, name: name, meta: meta)
    try file.check(limit: .max)
    try keep(file, data: data, actor: scope.kind.name + "/" + scope.id, made: true)
    return file
  }

  fileprivate func keep(_ file: MofuAttachment, data: Data, actor: String, made: Bool) throws {
    let key: [SQLValue] = [.text(actor), .text(file.id)]
    try execute(
      """
      INSERT INTO mofu_files(actor,id,size,type,made,state,touched)
      VALUES(?,?,?,?,?,?,unixepoch())
      """, key + [.integer(file.size), .text(file.type), .integer(made ? 1 : 0), made ? "unsent" : "stored"])
    for (index, start) in stride(from: data.startIndex, to: data.endIndex, by: partBytes).enumerated() {
      let end = start + min(data.endIndex - start, partBytes)
      try execute(
        "INSERT INTO mofu_file_chunks(actor,id,part,bytes) VALUES(?,?,?,?)",
        key + [.integer(Int64(index + 1)), .blob(data[start..<end])])
    }
  }
}

private struct UploadRequest: MofuRequest {
  let actor: String
  func fetch(_ db: MofuReader) throws -> [MofuUpload] {
    try db.sql(Scripts.shared.get()["uploads"][0], [.text(actor)]).map(MofuUpload.init)
  }
}

extension MofuScope {
  private var fileOwner: String { kind.name + "/" + id }

  /// Includes rejected uploads until the app explicitly evicts them.
  public func uploads() async throws -> [MofuUpload] {
    try await fetch(UploadRequest(actor: fileOwner))
  }
  public func watchUploads() -> AsyncThrowingStream<[MofuUpload], any Error> {
    watch(UploadRequest(actor: fileOwner))
  }

  public func localAttachment(_ file: MofuAttachment, maxBytes: Int64 = 32 * 1024 * 1024) async throws -> Data? {
    try file.check(limit: maxBytes)
    let rows = try await database.read(
      Scripts.shared.get()["file-data"][0],
      [.text(fileOwner), .text(file.id), .integer(file.size), .text(file.type)])
    guard !rows.isEmpty else { return nil }
    var result = Data(capacity: Int(file.size))
    for row in rows { result.append(try Data.read(row["bytes"])) }
    guard result.count == file.size else { throw MofuError.value("Incomplete local attachment.") }
    return result
  }

  /// Reads the local copy first. Remote reads use the same credential provider
  /// as sync. Opt into caching when this file should remain available offline.
  public func download(_ file: MofuAttachment, cache: Bool = false, maxBytes: Int64 = 32 * 1024 * 1024) async throws -> Data
  {
    if let local = try await localAttachment(file, maxBytes: maxBytes) { return local }
    guard let actor else { throw MofuError.unavailable("Use a MofuClient to download remote attachments.") }
    return try await actor.download(file, in: self, cache: cache, limit: maxBytes)
  }

  /// Never discard an unfinished upload unless explicitly requested.
  @discardableResult
  public func evictAttachment(_ file: MofuAttachment, discardPending: Bool = false) async throws -> Bool {
    try await database.write { tx in
      try !tx.sql(
        "DELETE FROM mofu_files WHERE actor=? AND id=? AND (state<>'unsent' OR ?) RETURNING 1",
        [.text(fileOwner), .text(file.id), .integer(discardPending ? 1 : 0)]
      ).isEmpty
    }
  }
}

extension SyncedActor {
  private func answer(_ id: String, _ state: String, _ upload: String? = nil) async throws {
    try await store.write { tx in
      try tx.execute(Scripts.shared.get()["file-answer"][0], [.text(name), .text(id), .text(state), try upload.sqlValue()])
    }
  }

  @discardableResult
  func registerFiles(onlyNew: Bool = false) async throws -> Bool {
    var visited = false
    let files = try await store.fetch(UploadRequest(actor: name), scope: nil)
    for file in files where file.rejected == nil && (!onlyNew || file.upload == nil) {
      var command = Mofu_V1_FromDevice()
      command.attach.id = try Data(hex: file.id)
      command.attach.size = UInt64(file.size)
      command.attach.mediaType = file.type
      let response = try await visit(command)
      visited = true
      switch response.attached?.answer {
      case .stored(true): try await answer(file.id, "stored")
      case .upload(let upload) where validFileID(upload): try await answer(file.id, "unsent", upload)
      case .refused(.tooLarge): try await answer(file.id, "tooLarge")
      case .refused(.taken): try await answer(file.id, "idTaken")
      default: throw MofuError.unavailable("Could not register this attachment. Retry sync.")
      }
    }
    return visited
  }

  func sendFiles() async throws {
    let files = try await store.fetch(UploadRequest(actor: name), scope: nil)
    for file in files {
      guard let upload = file.upload, file.rejected == nil else { continue }
      guard validFileID(file.id), validFileID(upload) else { throw MofuError.value("Invalid upload path.") }
      var marks = file.marks
      let parts = (file.size + Int64(partBytes) - 1) / Int64(partBytes)
      let path = file.id + "/" + upload
      let key: [SQLValue] = [.text(name), .text(file.id)]
      func send(_ method: String, _ path: String, _ body: Data) async throws -> HTTPURLResponse {
        let (response, _) = try await http.file(method, path: path, body: body)
        switch response.statusCode {
        case 204: return response
        case 400, 404, 409:
          try await answer(file.id, "unsent")
          throw MofuError.unavailable("Upload expired. Retry sync to start it again.")
        default: throw MofuError.unavailable("Attachment upload returned HTTP \(response.statusCode).")
        }
      }
      while Int64(marks.count) < parts {
        let part = Int64(marks.count + 1)
        guard
          let row = try await store.read(
            "SELECT bytes FROM mofu_file_chunks WHERE actor=? AND id=? AND part=?",
            key + [.integer(part)]
          ).first
        else {
          throw MofuError.value("Missing attachment part.")
        }
        let response = try await send("PUT", path + "/" + String(part), Data.read(row["bytes"]))
        guard let mark = response.value(forHTTPHeaderField: "ETag"), !mark.isEmpty else {
          throw MofuError.invalidResponse("Incomplete upload receipt.")
        }
        try await store.write { tx in
          try tx.execute(Scripts.shared.get()["file-progress"][0], key + [.text(upload), .integer(part), .text(mark)])
        }
        marks.append(mark)
      }
      _ = try await send("POST", path, JSONEncoder().encode(marks))
      try await answer(file.id, "stored")
    }
  }

  fileprivate func download(_ file: MofuAttachment, in scope: MofuScope, cache: Bool, limit: Int64) async throws -> Data {
    try await acquire()
    defer { release() }
    try Task.checkCancellation()
    if let local = try await scope.localAttachment(file, maxBytes: limit) { return local }
    let (response, data) = try await http.file("GET", path: file.id, size: Int(file.size))
    switch response.statusCode {
    case 409: throw MofuAttachmentError.pending
    case 404: throw MofuAttachmentError.unavailable
    case 200: break
    default: throw MofuError.unavailable("Download returned HTTP \(response.statusCode).")
    }
    guard data.count == file.size else { throw MofuError.invalidResponse("Incomplete download.") }
    if cache { try await store.write { try $0.keep(file, data: data, actor: name, made: false) } }
    return data
  }
}

extension HTTP {
  fileprivate func file(_ method: String, path: String, body: Data? = nil, size: Int = 0) async throws -> (
    HTTPURLResponse, Data
  ) {
    try Task.checkCancellation()
    var request = try await authenticated(url.appendingPathComponent("attachments/" + path))
    request.httpMethod = method
    if let body {
      request.httpBody = body
      request.setValue(
        method == "POST" ? "application/json" : "application/octet-stream", forHTTPHeaderField: "Content-Type")
    }
    let (bytes, response) = try await session.bytes(for: request, delegate: SameEndpoint())
    defer { bytes.task.cancel() }
    guard let response = response as? HTTPURLResponse else { throw MofuError.invalidResponse("Expected HTTP.") }
    switch response.statusCode {
    case 401: throw MofuError.notSignedIn
    case 403: throw MofuError.accessDenied
    case 200 where method == "GET":
      var data = Data()
      for try await byte in bytes {
        guard data.count < size else { throw MofuError.invalidResponse("Download exceeds declared size.") }
        data.append(byte)
      }
      return (response, data)
    default: return (response, Data())
    }
  }
}
