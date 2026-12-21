import Foundation
import SwiftProtobuf

extension URL {
  var mofuEndpoint: Bool {
    guard let host, !host.isEmpty, user == nil, password == nil, fragment == nil else { return false }
    let local = ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host.lowercased())
    return scheme == "https" || (scheme == "http" && local)
  }
}

final class SameEndpoint: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

struct HTTP: Sendable {
  static let type = "application/vnd.mofu.sync"
  let url: URL
  let token: @Sendable () async throws -> String?
  let session: URLSession

  func authenticated(_ endpoint: URL) async throws -> URLRequest {
    guard let token = try await token(), !token.isEmpty else { throw MofuError.notSignedIn }
    try Task.checkCancellation()
    var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData)
    request.httpShouldHandleCookies = false
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    return request
  }
  func post(_ data: Data, receive: (Mofu_V1_FromActor) async throws -> Void) async throws {
    var request = try await authenticated(url)
    request.httpMethod = "POST"
    request.httpBody = data
    request.setValue(Self.type, forHTTPHeaderField: "Content-Type")
    let (bytes, response) = try await session.bytes(for: request, delegate: SameEndpoint())
    defer { bytes.task.cancel() }
    guard let response = response as? HTTPURLResponse else { throw MofuError.invalidResponse("Expected HTTP.") }
    switch response.statusCode {
    case 401: throw MofuError.notSignedIn
    case 403: throw MofuError.accessDenied
    case 200: break
    default:
      let ray = response.value(forHTTPHeaderField: "CF-Ray").flatMap { id in
        id.range(of: "^[a-fA-F0-9]{12,24}-[A-Z]{3}$", options: .regularExpression) == nil ? nil : id
      }
      throw MofuError.http(
        status: response.statusCode, requestID: ray, retryAfter: response.value(forHTTPHeaderField: "Retry-After"))
    }
    guard response.mimeType == Self.type else { throw MofuError.invalidResponse("Unexpected sync content type.") }
    var length = 0
    var prefix = 0
    var frame = Data()
    for try await byte in bytes {
      if prefix < 4 {
        length = (length << 8) | Int(byte)
        prefix += 1
        if prefix == 4 {
          guard length > 0 && length <= 32 * 1024 * 1024 else { throw MofuError.invalidResponse("Invalid message size.") }
          frame.reserveCapacity(length)
        }
      } else {
        frame.append(byte)
        if frame.count == length {
          try Task.checkCancellation()
          try await receive(Mofu_V1_FromActor(serializedBytes: frame))
          length = 0
          prefix = 0
          frame.removeAll(keepingCapacity: true)
        }
      }
    }
    guard prefix == 0 else { throw MofuError.invalidResponse("Incomplete Mofu message.") }
  }
}

#if !os(watchOS)
  // watchOS uses URLSession HTTP exclusively, including in the simulator.
  extension Store {
    func account() throws -> String {
      guard let value = try read("SELECT account FROM mofu_client", []).first?["account"].string,
        !value.isEmpty
      else { throw MofuError.notSignedIn }
      return value
    }
  }

  extension HTTP {
    func notifications(account: String, definition: Projection, wake: @escaping @Sendable () -> Void) async throws {
      guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return }
      parts.scheme = url.scheme == "https" ? "wss" : "ws"
      parts.query = "notify"
      guard let endpoint = parts.url else { return }
      let hello = try Mofu_V1_FromDevice.hello(
        .object([
          "client": .string(UUID().uuidString), "account": .string(account),
        ]), definition: definition
      ).serializedData()
      var backoff = 1
      while !Task.isCancelled {
        do {
          let request = try await authenticated(endpoint)
          let task = session.webSocketTask(with: request)
          task.delegate = SameEndpoint()
          task.maximumMessageSize = 64 * 1024
          task.resume()
          defer { task.cancel(with: .goingAway, reason: nil) }
          try await withTaskCancellationHandler {
            try await task.send(.data(hello))
            guard case .data(let data) = try await task.receive(),
              case .welcome = try Mofu_V1_FromActor(serializedBytes: data).message
            else {
              wake()
              return
            }
            // Catch a commit made while the handshake was in progress.
            wake()
            backoff = 1
            let heartbeat = Task {
              do {
                while !Task.isCancelled {
                  try await Task.sleep(for: .seconds(30))
                  try await task.send(.string("ping"))
                }
              } catch { task.cancel(with: .goingAway, reason: nil) }
            }
            defer { heartbeat.cancel() }
            while !Task.isCancelled {
              let event = try await task.receive()
              if case .string("changed") = event { wake() }
              if case .data = event {
                wake()
                return
              }
            }
          } onCancel: {
            task.cancel(with: .goingAway, reason: nil)
          }
        } catch {
          try Task.checkCancellation()
        }
        try await Task.sleep(for: .milliseconds(Int.random(in: 250...backoff * 1000)))
        backoff = min(30, backoff * 2)
      }
    }
  }
#endif
