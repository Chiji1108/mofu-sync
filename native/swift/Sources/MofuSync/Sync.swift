import Foundation

public typealias TokenProvider = @Sendable () async throws -> String?

/// Holds authenticated sessions for one database. Calling actor does not
/// connect. Reuse this client across the app's screens.
public final class MofuClient: Sendable {
  let db: MofuDatabase
  private let server: URL
  private let token: TokenProvider
  private let session: URLSession
  private let lock = NSLock()
  private nonisolated(unsafe) var actors = [Data: SyncedActor]()

  public init(database: MofuDatabase, server: URL, session: URLSession = .shared, token: @escaping TokenProvider) throws {
    guard !database.store.shared else { throw MofuError.unavailable("Sync from the main app's connection.") }
    guard server.mofuEndpoint, server.query == nil else {
      throw MofuError.value("Use an HTTPS sync route without credentials, query or fragment.")
    }
    self.db = database
    self.server = server
    self.session = session
    self.token = token
  }

  public func actor(_ kind: MofuActor, _ id: String) throws -> SyncedActor {
    guard let definition = db.store.definitions[kind.name] else { throw MofuError.schema("Unknown sync actor " + kind.name) }
    try requireActorID(id)
    guard
      let path = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))),
      var parts = URLComponents(url: server, resolvingAgainstBaseURL: true)
    else { throw MofuError.value("Invalid sync actor id.") }
    if !parts.percentEncodedPath.hasSuffix("/") { parts.percentEncodedPath.append("/") }
    parts.percentEncodedPath += kind.name + "/" + path
    guard let endpoint = parts.url else { throw MofuError.value("Invalid sync endpoint.") }
    let name = kind.name + "/" + id
    let key = Data(name.utf8)
    return lock.withLock {
      if let actor = actors[key] { return actor }
      let actor = SyncedActor(
        name: name, id: id, store: db.store, definition: definition,
        http: HTTP(url: endpoint, token: token, session: session))
      actors[key] = actor
      return actor
    }
  }
}

public enum SyncStatus: Sendable, Equatable {
  case idle, syncing, synced, offline
  case stopped(MofuError)
}

public actor SyncedActor {
  public nonisolated let id: String
  nonisolated let name: String
  nonisolated let store: Store
  nonisolated let definition: Projection
  let http: HTTP
  private var busy = false
  private var queue = [(id: UUID, waiter: CheckedContinuation<Void, any Error>)]()
  private var listeners = [UUID: AsyncStream<SyncStatus>.Continuation]()
  public private(set) var status = SyncStatus.idle {
    didSet { if oldValue != status { for l in listeners.values { l.yield(status) } } }
  }
  init(name: String, id: String, store: Store, definition: Projection, http: HTTP) {
    self.name = name
    self.id = id
    self.store = store
    self.definition = definition
    self.http = http
  }
  public func statuses() -> AsyncStream<SyncStatus> {
    let id = UUID()
    let (stream, listener) = AsyncStream<SyncStatus>.makeStream(bufferingPolicy: .bufferingNewest(1))
    listeners[id] = listener
    listener.onTermination = { [weak self] _ in Task { await self?.stop(id) } }
    listener.yield(status)
    return stream
  }
  private func stop(_ id: UUID) { listeners[id] = nil }

  /// Await points release a Swift actor. Keep a whole exchange, including
  /// its final SQLite transaction, ordered with all other visits.
  func acquire() async throws {
    try Task.checkCancellation()
    if !busy {
      busy = true
      return
    }
    // Cancelling a queued screen or widget must not wait for a slow
    // upload. Only release() can transfer ownership of the active visit.
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, any Error>) in
        if Task.isCancelled { waiter.resume(throwing: CancellationError()) } else { queue.append((id, waiter)) }
      }
    } onCancel: {
      Task { await self.cancelWait(id) }
    }
  }
  private func cancelWait(_ id: UUID) {
    guard let index = queue.firstIndex(where: { $0.id == id }) else { return }
    queue.remove(at: index).waiter.resume(throwing: CancellationError())
  }
  func release() {
    if queue.isEmpty { busy = false } else { queue.removeFirst().waiter.resume() }
  }

  public nonisolated func pending() async throws -> Pending { try await store.pending(name) }
  public nonisolated func watchPending() -> AsyncThrowingStream<Pending, any Error> {
    observe(store: store) { try await self.pending() }
  }
  public func removeFromDevice(discardChanges: Bool = false) async throws {
    try await acquire()
    defer { release() }
    try Task.checkCancellation()
    try await store.remove(name, discard: discardChanges)
    status = .idle
  }

  /// Pull a snapshot or difference, then drain the writes present at the
  /// start of this call. Each request is independent and safe to retry.
  /// Retry one transient HTTP failure by default. Pass zero to return immediately
  /// on failure, e.g. near the end of a widget's execution window.
  public func sync(retries: Int = 1) async throws {
    try await perform(nil, retries: retries)
  }
  public func waitForPendingWrites() async throws {
    if try await !pending().isEmpty { try await sync() }
  }
  @discardableResult
  func perform(_ ask: Mofu_V1_Ask?, retries: Int = 1) async throws -> Mofu_V1_Page? {
    guard retries >= 0 else { throw MofuError.value("Expected a nonnegative retry count.") }
    try await acquire()
    defer { release() }
    try Task.checkCancellation()
    status = .syncing
    do {
      var attempt = 0
      while true {
        do {
          let page = try await exchange(ask)
          status = .synced
          return page
        } catch MofuError.http(let code, _, nil)
          where attempt < retries && ([408, 500, 502, 503, 504].contains(code) || (520...524).contains(code))
        {
          let cap = min(30_000, 500 << min(attempt, 6))
          attempt += 1
          try await Task.sleep(for: .milliseconds(Int.random(in: (cap / 2)...cap)))
        }
      }
    } catch let failure as MofuError {
      switch failure {
      case .outOfStep:
        try await store.resetCursor(name)
        status = .offline
      case .notSignedIn, .accessDenied, .ended, .differentAccount, .incompatible, .localConflict:
        status = .stopped(failure)
      default: status = .offline
      }
      throw failure
    } catch {
      status = Task.isCancelled ? .idle : .offline
      throw error
    }
  }

  // After a lost reply the actor may already have committed. Start with a
  // fresh hello, then use SQLite's remaining queue and a fresh credential.
  private func exchange(_ ask: Mofu_V1_Ask?) async throws -> Mofu_V1_Page? {
    let work = try await pending()
    // An ask includes a complete incremental pull. When nothing is
    // pending, let that single POST do both. A reset can defer the ask.
    if ask == nil || !work.isEmpty { _ = try await visit(nil) }
    if !work.isEmpty {
      let target = work.last
      try await registerFiles()
      while try await store.notAnswered(name, target) {
        try Task.checkCancellation()
        guard let batch = try await store.batch(name) else { throw MofuError.outOfStep }
        // A writer may have added a reference during the previous visit.
        // Freeze the batch first. A grant may itself return new changes,
        // so fetch the current batch again after any such exchange.
        if try await registerFiles(onlyNew: true) { continue }
        _ = try await visit(.push(batch, definition: definition))
      }
    }
    var page: Mofu_V1_Page?
    if let ask {
      var message = Mofu_V1_FromDevice()
      message.ask = ask
      repeat { page = try await visit(message).page } while page == nil
    }
    if !work.isEmpty { try await sendFiles() }
    return page
  }

  func visit(_ command: Mofu_V1_FromDevice?) async throws -> (page: Mofu_V1_Page?, attached: Mofu_V1_Attached?) {
    try Task.checkCancellation()
    let hello = try await store.open(name)
    var data = try Mofu_V1_FromDevice.hello(hello, definition: definition).framed()
    if let command { data += try command.framed() }
    let exchange = Exchange(name: name, store: store, known: hello, command: command)
    try await http.post(data) { try await exchange.accept($0) }
    return try await exchange.finish()
  }

  var holds = [HoldPolicy: HoldSession]()
}

private actor Exchange {
  let name: String
  let store: Store
  let known: JSONValue
  let command: Mofu_V1_FromDevice?
  var welcome: Mofu_V1_Welcome?
  var caughtUp = false
  var more = false
  var receivedPage: Mofu_V1_Page?
  var attached: Mofu_V1_Attached?
  init(name: String, store: Store, known: JSONValue, command: Mofu_V1_FromDevice?) {
    self.name = name
    self.store = store
    self.known = known
    self.command = command
  }
  func accept(_ envelope: Mofu_V1_FromActor) async throws {
    switch envelope.message {
    case .refused(let refused):
      switch refused.reason {
      case .unauthenticated: throw MofuError.notSignedIn
      case .ended: throw MofuError.ended
      default: throw MofuError.accessDenied
      }
    case .incompatible: throw MofuError.incompatible
    case .welcome(let w):
      guard welcome == nil else { throw MofuError.invalidResponse("Second welcome.") }
      if w.lastBatch > (try known["lastBatch"].unsigned()) {
        try await store.restore()
        throw MofuError.outOfStep
      }
      welcome = w
    case .changes(let changes):
      guard let welcome else { throw MofuError.invalidResponse("Expected a welcome.") }
      try await store.receive(
        name, rows: changes.changes, names: changes.names, mode: changes.hasAfter ? "changes" : "full",
        info: changes.info(welcome), more: changes.more)
      more = changes.more
      caughtUp = caughtUp || changes.caughtUp
    case .page(let page):
      guard case .ask(let ask) = command?.message, page.request == ask.request, caughtUp, !more, receivedPage == nil else {
        throw MofuError.invalidResponse("Unexpected page.")
      }
      try await store.receive(name, rows: page.rows, names: page.names, mode: "page", info: page.info(table: ask.table))
      receivedPage = page
    case .attached(let answer):
      guard case .attach(let file) = command?.message, answer.id == file.id, caughtUp, !more, attached == nil else {
        throw MofuError.invalidResponse("Unexpected attachment answer.")
      }
      attached = answer
    default: throw MofuError.invalidResponse("Unexpected sync message.")
    }
  }
  func finish() throws -> (Mofu_V1_Page?, Mofu_V1_Attached?) {
    guard welcome != nil, caughtUp, !more else { throw MofuError.invalidResponse("Incomplete sync response.") }
    return (receivedPage, attached)
  }
}
