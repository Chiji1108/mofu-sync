import Foundation

/// Exchange the application's bearer session for a short-lived sync
/// credential. Share one instance between actors of the same account.
/// A widget reading shared SQLite does not need either credential.
public actor SyncToken {
  private struct Reply: Decodable {
    let token: String
    let identity: String
    let expiresAt: Int64
    let serverTime: Int64
  }
  private struct Lease: Sendable {
    let token: String
    let refresh: ContinuousClock.Instant
  }

  private let endpoint: URL
  private let identity: String
  private let session: URLSession
  private let credential: TokenProvider
  private var cached: Lease?
  private var pending: Task<Void, Never>?
  private var waiters: [UUID: CheckedContinuation<String?, any Error>] = [:]
  private var epoch: UInt64 = 0

  public init(endpoint: URL, identity: String, session: URLSession = .shared, credential: @escaping TokenProvider) throws {
    guard !identity.isEmpty, endpoint.mofuEndpoint
    else { throw MofuError.value("Use an HTTPS credential endpoint and an account ID.") }
    self.endpoint = endpoint
    self.identity = identity
    self.session = session
    self.credential = credential
  }

  public nonisolated var provider: TokenProvider { { try await self.value() } }

  public func invalidate() {
    epoch &+= 1
    pending?.cancel()
    cached = nil
    finish(.success(nil))
  }

  public func value() async throws -> String? {
    try Task.checkCancellation()
    if let cached, ContinuousClock.now < cached.refresh { return cached.token }
    let at = epoch
    let id = UUID()
    let token: String? = try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { waiter in
        guard !Task.isCancelled else { return waiter.resume(throwing: CancellationError()) }
        waiters[id] = waiter
        if pending == nil { pending = Task { await renew() } }
      }
    } onCancel: {
      Task { await self.cancelWait(id) }
    }
    try Task.checkCancellation()
    return at == epoch ? token : nil
  }

  // One screen closing must not interrupt renewal for another actor.
  private func cancelWait(_ id: UUID) {
    guard let waiter = waiters.removeValue(forKey: id) else { return }
    waiter.resume(throwing: CancellationError())
    if waiters.isEmpty {
      pending?.cancel()
      pending = nil
    }
  }

  private func renew() async {
    do {
      let lease = try await issue()
      guard !Task.isCancelled else { return }
      cached = lease
      finish(.success(lease?.token))
    } catch {
      if !Task.isCancelled { finish(.failure(error)) }
    }
  }

  private func finish(_ result: Result<String?, any Error>) {
    pending = nil
    for waiter in waiters.values { waiter.resume(with: result) }
    waiters.removeAll()
  }

  private func issue() async throws -> Lease? {
    guard let login = try await credential(), !login.isEmpty else { return nil }
    try Task.checkCancellation()
    var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    request.httpMethod = "POST"
    request.httpShouldHandleCookies = false
    request.setValue("Bearer " + login, forHTTPHeaderField: "Authorization")
    let start = ContinuousClock.now
    let (bytes, response) = try await session.bytes(for: request, delegate: SameEndpoint())
    defer { bytes.task.cancel() }
    guard let response = response as? HTTPURLResponse else { throw MofuError.invalidResponse("Expected HTTP.") }
    switch response.statusCode {
    case 401, 403: return nil
    case 200: break
    default: throw MofuError.unavailable("Token issuer returned HTTP \(response.statusCode).")
    }
    var data = Data()
    for try await byte in bytes {
      guard data.count < 16_384 else { throw MofuError.invalidResponse("Credential response too large.") }
      data.append(byte)
    }
    let reply = try JSONDecoder().decode(Reply.self, from: data)
    guard reply.identity.utf8.elementsEqual(identity.utf8) else { return nil }
    guard !reply.token.isEmpty, reply.token.utf8.count <= 8192, reply.token.utf8.allSatisfy({ (33...126).contains($0) }),
      reply.serverTime > 0, reply.expiresAt > reply.serverTime
    else {
      throw MofuError.invalidResponse("Invalid sync credential.")
    }
    // The device clock may disagree with the Worker. Count transit time
    // against the lease and renew early enough for the next request.
    let ttl = min(3_600_000, reply.expiresAt - reply.serverTime)
    let refresh = start + .milliseconds(ttl - min(30_000, ttl / 5))
    guard refresh > .now else { throw MofuError.unavailable("Credential expired during issuance.") }
    return Lease(token: reply.token, refresh: refresh)
  }
}
