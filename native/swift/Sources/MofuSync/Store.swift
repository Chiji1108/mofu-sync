import Foundation
import MofuStorage
import SQLite3

/// Generated from the app's schema and migration history.
public struct MofuSchema: Sendable {
  let json: String
  public init(_ json: String) { self.json = json }
}

public struct MofuActor: Hashable, Sendable {
  public let name: String
  public init(_ name: String) { self.name = name }
}

struct Projection: Sendable {
  let name: String
  let digest: String
  let tables: [String: JSONValue]
  let blobs: [String: Set<String>]
  init(_ definition: JSONValue) throws {
    guard definition["format"].int == 1 else { throw MofuError.schema("Unsupported contract version.") }
    let manifest = definition["manifest"]
    name = try manifest["actor"].text()
    digest = try definition["digest"].text()
    var specs: [String: JSONValue] = [:]
    for table in manifest["tables"].list {
      specs[try table["name"].text()] = table
    }
    tables = specs
    blobs = specs.mapValues { spec in
      Set(spec["columns"].list.filter { $0["type"].string == "blob" }.compactMap { $0["name"].string })
    }
  }
}

private struct Plan: Sendable {
  let kind: String
  let look: String
  let delete: String
  let update: String?
  let insert: String
  let triggers: [String]
  let check: String
  let name: String
  init(_ row: MofuRow, _ sql: Scripts) throws {
    func render(_ text: String) throws -> String {
      var result = text
      while let left = result.range(of: "{{"), let right = result.range(of: "}}", range: left.upperBound..<result.endIndex) {
        let key = String(result[left.upperBound..<right.lowerBound])
        guard let value = row[key].string else { throw MofuError.schema("Missing SQL fragment \(key)") }
        result.replaceSubrange(left.lowerBound..<right.upperBound, with: value)
      }
      return result
    }
    name = try String.read(row["tbl"])
    kind = try String.read(row["kind"])
    look = try render(sql["look"][0])
    delete = try render(sql["show-delete"][0])
    update = row["updates"] == .null ? nil : try render(sql["show-update"][0])
    insert = try render(sql["show-insert"][0])
    triggers = try sql["triggers"].map(render)
    check = try render(sql["check-existing"][0])
  }
}

struct Scripts: Sendable {
  private let entries: [String: [String]]
  init() throws {
    let names = [
      "catalog", "schema", "claim", "define", "owned", "columns", "validate", "writes", "capture",
      "confirm", "replay", "plan", "triggers", "check-existing", "look", "show-delete", "show-update",
      "show-insert", "begin", "stage", "answer", "apply", "finish", "batch", "hello", "pending", "snapshot",
      "still-pending", "range", "ranges", "atomic", "adopt", "migrate", "observe", "record", "delivery",
      "uploads", "file-answer", "file-progress", "file-data", "file-restore",
    ]
    var entries: [String: [String]] = [:]
    for name in names {
      entries[name] = try Statements.load(name).trimmingCharacters(in: .whitespacesAndNewlines).components(
        separatedBy: "\n-- next\n")
    }
    self.entries = entries
  }
  subscript(_ name: String) -> [String] { entries[name]! }
  static let shared = Result { try Scripts() }
}

private func prepare(
  _ db: SQLite, _ schema: MofuSchema, _ identity: String?, _ shared: Bool, _ scripts: Scripts, _ replica: Replica?,
  _ recover: Bool
) throws -> (
  [String: Projection], [Plan]
) {
  let config = try JSONValue(schema.json)
  guard config["schema"]["version"].int == 1 else { throw MofuError.schema("Unsupported schema version.") }
  var actors: [String: Projection] = [:]
  for raw in config["definitions"].list {
    let def = try Projection(raw)
    actors[def.name] = def
  }
  let migrations = config["migrations"].list
  guard let last = try migrations.last?["checksum"].text() else { throw MofuError.schema("Generate a migration first.") }
  func verify() throws -> Bool {
    let hasCatalog = try !db.run("SELECT 1 FROM sqlite_schema WHERE name='mofu_catalog'").isEmpty
    if hasCatalog {
      let catalog = try db.run("SELECT abi,revision FROM mofu_catalog").first
      guard catalog?["abi"].int == 1, !shared || catalog?["revision"].string == last else {
        throw MofuError.schema("Open this database in the main app to migrate it first.")
      }
      guard let client = try db.run("SELECT account,client FROM mofu_client").first else {
        throw MofuError.schema("Missing device catalog.")
      }
      db.hasSyncStorage = client["client"].string != ""
      let account = client["account"].string
      if let identity, let account, !account.isEmpty && !identity.utf8.elementsEqual(account.utf8) {
        throw MofuError.differentAccount
      }
    } else {
      guard !shared else { throw MofuError.schema("Open this database in the main app first.") }
      if try !db.run("SELECT 1 FROM sqlite_schema WHERE name GLOB 'mofu_*'").isEmpty {
        throw MofuError.schema("Unrecognized Mofu storage. Choose a separate file.")
      }
    }
    return hasCatalog
  }
  if shared {
    try db.snapshot {
      _ = try verify()
      guard actors.isEmpty || db.hasSyncStorage else { throw MofuError.schema("Open this database in the main app first.") }
      if db.hasSyncStorage { try replica?.checkShared(db) }
    }
    return (actors, [])
  }
  let plans = try db.transaction {
    let hasCatalog = try verify()
    for s in scripts["catalog"] { try db.run(s) }
    let applied = try db.run("SELECT name,checksum FROM mofu_migrations ORDER BY name")
    for (i, row) in applied.enumerated() {
      guard migrations.indices.contains(i), row["name"].string == migrations[i]["name"].string,
        row["checksum"].string == migrations[i]["checksum"].string
      else {
        throw MofuError.schema("This database has a newer or different migration history.")
      }
    }
    if hasCatalog {
      for row in try db.run(scripts["owned"][0]) { try db.run(String.read(row["statement"])) }
    }
    for step in migrations.dropFirst(applied.count) {
      var adopt = false
      if step["baseline"] != .null {
        let action = try db.run(scripts["adopt"][0], [step["baseline"].parameter()]).first?["action"].string
        guard action != "mismatch" else { throw MofuError.schema("SQLite schema differs from the import baseline.") }
        adopt = action == "adopt"
      }
      if !adopt { for statement in step["statements"].list { try db.run(statement.text()) } }
      try db.run(scripts["migrate"][0], [.text(step["name"].text()), .text(step["checksum"].text())])
    }
    db.hasSyncStorage = db.hasSyncStorage || !actors.isEmpty
    let account = SQLValue.text(identity ?? "")
    let client = db.hasSyncStorage ? UUID().uuidString : ""
    try db.run(scripts["claim"][0], [.text(client), account])
    try db.run(scripts["claim"][1], [account])
    let plans = db.hasSyncStorage ? try installSync(db, scripts, schema) : []
    for row in try db.run(scripts["observe"][0], [.text(schema.json)]) {
      try db.run(String.read(row["statement"]))
    }
    try db.run("INSERT OR REPLACE INTO mofu_catalog VALUES(1,1,?)", [.text(last)])
    if db.hasSyncStorage {
      try replica?.bind(db, recover: recover) { try restart(db, scripts, plans) }
    }
    return plans
  }
  return (actors, plans)
}

private func installSync(_ db: SQLite, _ scripts: Scripts, _ schema: MofuSchema) throws -> [Plan] {
  for s in scripts["schema"] { try db.run(s) }
  for s in scripts["define"] { try db.run(s, s.contains("?1") ? [.text(schema.json)] : []) }
  try db.run("CREATE VIEW mofu_columns AS " + scripts["columns"][0])
  if let error = try db.run(scripts["validate"][0]).first?["error"].string { throw MofuError.schema(error) }
  for name in ["capture", "confirm", "writes", "replay"] { try db.run(scripts[name][0]) }
  let plans = try db.run(scripts["plan"][0]).map { try Plan($0, scripts) }
  for p in plans {
    guard try db.run(p.check).isEmpty else {
      throw MofuError.schema("Rows in \(p.name) already name an actor. Assign it after opening Mofu to import them.")
    }
    for s in p.triggers { try db.run(s) }
  }
  return plans
}

actor Store {
  let db: SQLite
  let requests = RequestRegistry()
  private var refreshQueued = false
  private let scripts: Scripts
  private let plans: [Plan]
  nonisolated let definitions: [String: Projection]
  let shared: Bool
  nonisolated let hasSyncStorage: Bool
  private var observers: [UUID: AsyncStream<Void>.Continuation] = [:]
  private var monitor: Task<Void, Never>?
  private let onDisk: Bool

  init(
    file: URL?, schema: MofuSchema, identity: String?, shared: Bool, readOnly: Bool, markerFile: URL? = nil,
    recoverCopy: Bool = false
  ) throws {
    let db = try SQLite(file: file, readOnly: readOnly)
    let scripts = try Scripts.shared.get()
    let marker = file.map { Replica(url: markerFile ?? $0.appendingPathExtension("mofu-replica")) }
    let (actors, plans) = try prepare(db, schema, identity, shared, scripts, marker, recoverCopy)
    self.db = db
    self.scripts = scripts
    self.plans = plans
    self.shared = shared
    self.hasSyncStorage = db.hasSyncStorage
    self.definitions = actors
    self.onDisk = file != nil
  }

  private func stop(_ id: UUID) {
    observers[id] = nil
    stopMonitoringIfIdle()
  }
  func stopMonitoringIfIdle() {
    if observers.isEmpty && requests.isEmpty {
      monitor?.cancel()
      monitor = nil
    }
  }
  private func notify() {
    for (_, observer) in observers { observer.yield(()) }
    queueRequests()
  }
  private func queueRequests() {
    // Let writers release the actor before a potentially expensive read.
    if !requests.isEmpty && !refreshQueued {
      refreshQueued = true
      Task { refreshRequests() }
    }
  }
  private func refreshRequests() {
    refreshQueued = false
    requests.refresh(db)
    stopMonitoringIfIdle()
  }
  private func dataVersion() -> Int64? { try? db.run("PRAGMA data_version").first?.values.first?.int }
  func changes() -> AsyncStream<Void> {
    let id = UUID()
    let (stream, listener) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    observers[id] = listener
    listener.onTermination = { [weak self] _ in Task { await self?.stop(id) } }
    startMonitoring()
    listener.yield(())
    return stream
  }
  func startMonitoring() {
    // A different process cannot run a callback in this one. data_version
    // changes only for commits by other connections, including widgets.
    if onDisk && monitor == nil {
      var previous = dataVersion()
      monitor = Task { [weak self] in
        while !Task.isCancelled {
          do { try await Task.sleep(for: .milliseconds(500)) } catch { break }
          guard let self else { break }
          let current = await self.dataVersion()
          if current != previous {
            previous = current
            await self.notify()
          }
        }
      }
    }
  }
  func read(_ sql: String, _ args: [SQLValue]) throws -> [MofuRow] {
    try db.application { try db.run(sql, args, reading: true) }
  }
  func write<T: Sendable>(_ body: @Sendable (MofuTransaction) throws -> T) throws -> T {
    let start = db.changes
    let value = try db.transaction {
      let tx = MofuTransaction(db, owner: self)
      defer { tx.invalidate() }
      return try db.application { try body(tx) }
    }
    // Replacing a view changes the schema but not sqlite3_total_changes.
    if db.changes != start { notify() } else { queueRequests() }
    return value
  }
}

public struct Pending: Sendable, Decodable, Equatable {
  public let count: Int
  public let uploads: Int
  public let version: Int64?
  let last: Int64
  public var isEmpty: Bool { count == 0 && uploads == 0 }
}
public struct HeldRange: Sendable, Equatable {
  public let after: Int64
  public let through: Int64?
  public var hasOlder: Bool { after > 0 }
  public var hasNewer: Bool { through != nil }
}

public struct FailedChange: Decodable, Sendable, Equatable, Identifiable {
  public enum Failure: String, Decodable, Sendable { case rejected, rowDeleted, notSent, unknown }
  public let id: Int64
  public let actor: String
  public let table: String
  public let key: JSONValue
  public let change: String
  public let values: JSONValue?
  public let failure: Failure
  public let reason: String?
}

extension MofuDatabase {
  public func failures() async throws -> [FailedChange] {
    guard store.hasSyncStorage else { return [] }
    let sql = "SELECT json_set(outcome,'$.id',id) AS failure FROM mofu_outcomes ORDER BY id"
    return try await read(sql).map {
      try JSONDecoder().decode(FailedChange.self, from: Data(String.read($0["failure"]).utf8))
    }
  }
  public func watchFailures() -> AsyncThrowingStream<[FailedChange], any Error> {
    observe(store: store) { try await self.failures() }
  }
  public func acknowledge(_ failure: FailedChange) async throws {
    guard store.hasSyncStorage else { return }
    try await execute("DELETE FROM mofu_outcomes WHERE id=?", [.integer(failure.id)])
  }
}

extension Store {
  func pending(_ name: String) throws -> Pending {
    let row = try db.run(scripts["pending"][0], [.text(name)])[0]
    return try JSONDecoder().decode(Pending.self, from: Data(String.read(row["message"]).utf8))
  }
  func notAnswered(_ name: String, _ through: Int64) throws -> Bool {
    try !db.run(scripts["still-pending"][0], [.text(name), .integer(through)]).isEmpty
  }
  func ranges(_ name: String, _ table: String, _ partition: JSONValue) throws -> [HeldRange] {
    let row = try db.run(scripts["range"][0], [.text(name), .text(table), partition.parameter()])[0]
    return try JSONValue(String.read(row["message"])).list.map { range in
      guard range.list.count == 2 else { throw MofuError.value("Invalid stored range.") }
      return HeldRange(after: try range.list[0].number(), through: range.list[1].int)
    }
  }
  func open(_ name: String) throws -> JSONValue {
    guard !shared else { throw MofuError.unavailable("Sync from the main app's connection.") }
    return try db.transaction {
      let commands = scripts["hello"]
      for s in commands.dropLast() { try db.run(s, [.text(name)]) }
      let hello = try db.run(commands.last!, [.text(name)])[0]
      return try JSONValue(String.read(hello["message"]))
    }
  }
  func batch(_ name: String) throws -> JSONValue? {
    try db.transaction {
      let commands = scripts["batch"]
      try db.run(commands[0], [.text(name)])
      guard let text = try db.run(commands[1], [.text(name)]).first?["message"].string else { return nil }
      return try JSONValue(text)
    }
  }
  func restore() throws {
    guard hasSyncStorage else { return }
    try db.transaction { try restart(db, scripts, plans) }
    notify()
  }
  func resetCursor(_ name: String) throws {
    try db.run("UPDATE mofu_actors SET cursor=NULL WHERE name=?", [.text(name)])
  }
  func remove(_ name: String, discard: Bool) throws {
    try db.transaction {
      let state = try pending(name)
      if !discard && !state.isEmpty { throw MofuError.pending(writes: state.count, uploads: state.uploads) }
      try db.run("INSERT OR IGNORE INTO mofu_actors(name,last_batch) SELECT ?,seq FROM mofu_client", [.text(name)])
      try apply(db, scripts, plans, name, mode: "remove", info: .object([:]))
    }
    notify()
  }
  func receive(
    _ name: String, rows: [Mofu_V1_Change], names: [Mofu_V1_Names], mode: String, info: JSONValue, more: Bool = false
  ) throws {
    let changes = try JSONValue.array(rows.map { try $0.json(names) }).parameter()
    do {
      try db.transaction {
        guard let state = try db.run(scripts["snapshot"][0], [.text(name)]).first?["message"].string else {
          throw MofuError.outOfStep
        }
        let snapshot = try JSONValue(state)
        if mode == "changes" && snapshot["version"] != info["after"]
          || mode == "page" && snapshot["version"] != info["version"]
        {
          throw MofuError.outOfStep
        }
        try db.run(scripts["stage"][0], [.text(name), changes])
        if !more { try apply(db, scripts, plans, name, mode: mode, info: info) }
      }
    } catch MofuError.sqlite(let code, _) where code & 0xff == SQLITE_CONSTRAINT {
      throw MofuError.localConflict
    }
    if !more { notify() }
  }
}

private func restart(_ db: SQLite, _ scripts: Scripts, _ plans: [Plan]) throws {
  for row in try db.run("SELECT name FROM mofu_actors") {
    try apply(db, scripts, plans, String.read(row["name"]), mode: "copy", info: .object([:]))
  }
  try db.run(scripts["file-restore"][0])
  try db.run("UPDATE mofu_client SET client=?", [.text(UUID().uuidString)])
}

private func apply(_ db: SQLite, _ scripts: Scripts, _ plans: [Plan], _ name: String, mode: String, info: JSONValue) throws {
  let kind = String(name.prefix { $0 != "/" })
  let tables = plans.filter { $0.kind == kind }
  try db.run(scripts["begin"][0])
  try db.run(scripts["begin"][1], [.text(name), .text(mode), info.parameter()])
  for s in scripts["answer"] { try db.run(s) }
  if mode == "page" { try db.run(scripts["ranges"][0]) }
  for table in tables { try db.run(table.look) }
  for s in scripts["apply"] { try db.run(s) }
  for table in tables.reversed() { try db.run(table.delete) }
  for table in tables {
    if let update = table.update { try db.run(update) }
    try db.run(table.insert)
  }
  for s in scripts["finish"] { try db.run(s) }
}
