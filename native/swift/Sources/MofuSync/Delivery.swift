import Foundation

/// Local facts about one actor and primary key. A confirmed row can still
/// have a prior issue awaiting a user decision. An unavailable row may be
/// outside the held pages, so it is never proof that a delete succeeded.
public struct MofuRecordStatus: Equatable, Sendable, Decodable {
  public let pending: Int
  public let arrival: Int64?
  public let failures: [FailedChange]
  public var isConfirmed: Bool { pending == 0 && arrival != nil }
  public static let empty = Self(pending: 0, arrival: nil, failures: [])
}

public struct MofuRecordRequest<R: MofuRecord>: MofuRequest {
  let table: MofuTable<R>
  let key: [SQLValue]
  let error: String?

  init(_ table: MofuTable<R>, _ key: MofuKey<R>) {
    self.table = table
    do {
      self.key = try key.values.map { try $0.sqlValue() }
      self.error = nil
    } catch {
      self.key = []
      self.error = error.localizedDescription
    }
  }

  public func fetch(_ db: MofuReader) throws -> MofuRecordStatus {
    guard let scope = db.scope else { throw MofuError.value("Use an actor scope to read record status.") }
    try scope.validate(table)
    if let error { throw MofuError.value(error) }
    guard !key.isEmpty, key.count == table.key.filter({ $0 != table.actor }).count, !key.contains(.null) else {
      throw MofuError.value("Expected the complete row key.")
    }
    let parameters = Array(repeating: "?", count: key.count).joined(separator: ",")
    let sql = try Scripts.shared.get()["record"][0].replacingOccurrences(of: "{{keys}}", with: parameters)
    let args: [SQLValue] = [.text(scope.kind.name + "/" + scope.id), .text(table.name)] + key
    guard let result = try db.sql(sql, args).first?["message"].string else {
      throw MofuError.value("Could not read record status.")
    }
    return try JSONDecoder().decode(MofuRecordStatus.self, from: Data(result.utf8))
  }
}

extension MofuTable {
  /// A request suitable for MofuQuery, scoped fetch or scoped watch.
  public func status(_ key: MofuKey<Row>) -> MofuRecordRequest<Row> {
    MofuRecordRequest(self, key)
  }
}

extension MofuScope {
  /// Apply a correction and consume the failure in the same transaction.
  /// A second handler racing this one sees false. Pass an empty body to
  /// dismiss. Reconcile unknown outcomes with the server before retrying.
  @discardableResult
  public func resolve(
    _ failure: FailedChange,
    _ correct: @escaping @Sendable (MofuTransaction) throws -> Void = { _ in }
  ) async throws -> Bool {
    guard failure.actor.utf8.elementsEqual((kind.name + "/" + id).utf8) else {
      throw MofuError.value("The failed change belongs to a different actor.")
    }
    return try await write { tx in
      let sql = "SELECT json_set(outcome,'$.id',id) AS failure FROM mofu_outcomes WHERE id=? AND outcome ->> 'actor'=?"
      guard let row = try tx.sql(sql, [.integer(failure.id), .text(failure.actor)]).first else { return false }
      let saved = try JSONDecoder().decode(FailedChange.self, from: Data(String.read(row["failure"]).utf8))
      guard saved == failure else { throw MofuError.value("This is a different failed change.") }
      try tx.execute("DELETE FROM mofu_outcomes WHERE id=?", [.integer(failure.id)])
      try correct(tx)
      return true
    }
  }
}
