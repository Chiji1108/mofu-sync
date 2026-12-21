import Foundation

/// A client shares one polling loop and at most one notification socket
/// across callers with the same actor and refresh policy.
struct HoldPolicy: Hashable, Sendable {
  let interval: Duration
  let realtime: Bool
}

private typealias Signals = AsyncThrowingStream<Void, any Error>

struct HoldSession {
  fileprivate struct Listener {
    let completion: Signals.Continuation
    let page: Partition?
  }

  fileprivate let id = UUID()
  fileprivate let wake: Signals.Continuation
  fileprivate var listeners: [UUID: Listener] = [:]
  fileprivate var worker: Task<Void, Never>?
}

extension Partition {
  /// Keep this actor current and load the partition when it is missing,
  /// including on reconnection or after a full resync.
  #if os(watchOS)
    public func hold(pollEvery: Duration = .seconds(30)) async throws {
      try await actor.follow(HoldPolicy(interval: pollEvery, realtime: false), page: self)
    }
  #else
    public func hold(pollEvery: Duration = .seconds(30), realtime: Bool = false) async throws {
      try await actor.follow(HoldPolicy(interval: pollEvery, realtime: realtime), page: self)
    }
  #endif

  fileprivate func matches(_ other: Partition?) -> Bool {
    guard let other, table == other.table else { return false }
    if case .string(let a) = value, case .string(let b) = other.value {
      return a.utf8.elementsEqual(b.utf8)
    }
    return value == other.value
  }
}

extension SyncedActor {
  /// Run in a view or scene task. Cancelling the last caller releases the
  /// HTTP loop and optional socket, including during backoff.
  #if os(watchOS)
    public func hold(pollEvery: Duration = .seconds(30)) async throws {
      try await follow(HoldPolicy(interval: pollEvery, realtime: false))
    }
  #else
    public func hold(pollEvery: Duration = .seconds(30), realtime: Bool = false) async throws {
      try await follow(HoldPolicy(interval: pollEvery, realtime: realtime))
    }
  #endif

  fileprivate func follow(_ policy: HoldPolicy, page: Partition? = nil) async throws {
    guard policy.interval > .zero else { throw MofuError.value("Expected a positive refresh interval.") }
    try Task.checkCancellation()
    let listener = UUID()
    let (lifetime, completion) = Signals.makeStream()
    if holds[policy] == nil {
      let (events, wake) = Signals.makeStream(bufferingPolicy: .bufferingNewest(1))
      var session = HoldSession(wake: wake)
      let generation = session.id
      session.worker = Task {
        do {
          try await self.refresh(policy, events: events, wake: wake)
          self.finish(policy, generation, error: nil)
        } catch {
          self.finish(policy, generation, error: error)
        }
      }
      holds[policy] = session
    } else if let page, holds[policy]?.listeners.values.contains(where: { page.matches($0.page) }) == false {
      holds[policy]?.wake.yield(())
    }
    holds[policy]?.listeners[listener] = .init(completion: completion, page: page)
    defer {
      // An earlier worker can finish after another view has resubscribed.
      if holds[policy]?.listeners.removeValue(forKey: listener) != nil && holds[policy]?.listeners.isEmpty == true {
        holds.removeValue(forKey: policy)?.worker?.cancel()
      }
    }
    for try await _ in lifetime {}
  }

  private func finish(_ policy: HoldPolicy, _ generation: UUID, error: (any Error)?) {
    guard holds[policy]?.id == generation, let session = holds.removeValue(forKey: policy) else { return }
    for listener in session.listeners.values { listener.completion.finish(throwing: error) }
  }

  private func refresh(_ policy: HoldPolicy, events: Signals, wake: Signals.Continuation) async throws {
    // Subscribe before the first request so that commits during a visit
    // are remembered, including between a response and the next wait.
    let writes = Task {
      do {
        for try await state in watchPending() where !state.isEmpty { wake.yield(()) }
      } catch { wake.finish(throwing: error) }
    }
    defer {
      writes.cancel()
      wake.finish()
    }
    #if !os(watchOS)
      let channel = Task {
        if policy.realtime {
          try await http.notifications(account: store.account(), definition: definition) { wake.yield(()) }
        }
      }
      defer { channel.cancel() }
    #endif
    var iterator = events.makeAsyncIterator()
    var backoff = 1
    while !Task.isCancelled {
      do {
        try await sync(retries: 0)
        var checked: [Partition] = []
        for page in holds[policy]?.listeners.values.compactMap(\.page) ?? [] {
          try Task.checkCancellation()
          if checked.contains(where: { page.matches($0) }) { continue }
          try await page.loadNewest()
          checked.append(page)
        }
        backoff = 1
      } catch {
        try Task.checkCancellation()
        if case .stopped = status { throw error }
        var pause = Int.random(in: 250...backoff * 1000)
        if let e = error as? MofuError {
          switch e {
          case .http(_, _, let header): pause = max(pause, retryDelay(header))
          case .unavailable, .invalidResponse, .outOfStep: break
          default: throw e
          }
        }
        try await Task.sleep(for: .milliseconds(pause))
        backoff = min(30, backoff * 2)
        continue
      }
      let timer = Task {
        try await Task.sleep(for: policy.interval)
        wake.yield(())
      }
      defer { timer.cancel() }
      if try await iterator.next() == nil { return }
    }
  }
}

/// A held sync waits for the longer of its own backoff and the server's
/// Retry-After. Keep the interval within the timer range on 32-bit watches.
func retryDelay(_ header: String?, now: Date = Date()) -> Int {
  guard let value = header?.trimmingCharacters(in: .whitespaces), !value.isEmpty else { return 0 }
  let seconds: Double
  if value.utf8.allSatisfy({ (48...57).contains($0) }) {
    seconds = Double(value) ?? 0
  } else {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    guard let date = format.date(from: value) else { return 0 }
    seconds = date.timeIntervalSince(now)
  }
  return Int(min(Double(Int32.max), max(0, seconds * 1000)).rounded(.up))
}
