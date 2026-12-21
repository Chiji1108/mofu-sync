/// SQLite's plan tree. Detail text varies across SQLite releases.
public struct MofuPlanStep: Equatable, Sendable {
  public let id: Int64
  public let parent: Int64
  public let detail: String
}

public struct MofuQueryTrace: Sendable {
  public let sql: String
  public let parameterCount: Int
  public let rowCount: Int
  public let duration: Duration
  public let plan: [MofuPlanStep]
}

public struct MofuQueryProfile<Value: Sendable>: Sendable {
  public let value: Value
  public let statements: [MofuQueryTrace]
}

// Scope the recorder to this read. No connection-global callbacks and no
// expanded SQL or bound values in the log.
final class ReadTrace {
  var statements: [MofuQueryTrace] = []

  func record(_ sql: String, parameters: Int, rows: Int, duration: Duration, plan: [MofuRow]) throws {
    let steps = try plan.map { row in
      MofuPlanStep(id: try row.decode(0), parent: try row.decode(1), detail: try row.decode(3))
    }
    statements.append(.init(sql: sql, parameterCount: parameters, rowCount: rows, duration: duration, plan: steps))
  }
}

extension Store {
  func profile<R: MofuRequest>(_ request: R, scope: ScopeKey?) throws -> MofuQueryProfile<R.Value> {
    try db.snapshot {
      let trace = ReadTrace()
      let (value, _) = try MofuReader.run(request, in: db, scope: scope, trace: trace)
      return .init(value: value, statements: trace.statements)
    }
  }
}

extension MofuDatabase {
  /// Execute one read-only request and inspect each statement in this snapshot.
  public func profile<R: MofuRequest>(_ request: R) async throws -> MofuQueryProfile<R.Value> {
    try await store.profile(request, scope: nil)
  }
}

extension MofuScope {
  public func profile<R: MofuRequest>(_ request: R) async throws -> MofuQueryProfile<R.Value> {
    try await database.store.profile(request, scope: key)
  }
}
