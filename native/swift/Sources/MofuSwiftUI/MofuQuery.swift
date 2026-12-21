import Foundation
import MofuSync
import SwiftUI

private struct DatabaseKey: EnvironmentKey {
  static let defaultValue: MofuDatabase? = nil
}

private struct ScopeKey: EnvironmentKey {
  static let defaultValue: MofuScope? = nil
}

extension EnvironmentValues {
  public var mofuDatabase: MofuDatabase? {
    get { self[DatabaseKey.self] }
    set {
      self[DatabaseKey.self] = newValue
      self[ScopeKey.self] = nil
    }
  }
  public var mofuScope: MofuScope? {
    get { self[ScopeKey.self] }
    set {
      self[ScopeKey.self] = newValue
      self[DatabaseKey.self] = newValue?.database
    }
  }
}

extension View {
  /// Inject an unscoped file. Pass nil to detach the account immediately.
  public func mofu(_ database: MofuDatabase?) -> some View {
    environment(\.mofuDatabase, database)
  }

  /// Restrict all descendant typed queries to this actor. Reading the
  /// environment never starts networking. Hold the actor in a view task.
  public func mofu(_ scope: MofuScope) -> some View {
    environment(\.mofuScope, scope)
  }
}

/// State of a local read. An empty or missing row is a successful result,
/// independent of the connection state of the actor.
public enum MofuQueryState<Value: Sendable>: Sendable {
  case loading
  case ready(Value)
  case failed(any Error)

  public var isLoading: Bool {
    if case .loading = self { return true }
    return false
  }

  public var error: (any Error)? {
    if case .failed(let error) = self { return error }
    return nil
  }

  public var value: Value? {
    if case .ready(let value) = self { return .some(value) }
    return nil
  }
}

@MainActor
final class QueryObserver<Value: Equatable & Sendable>: ObservableObject {
  // A different database can use exactly the same actor id and request.
  // Retain the active file to rule out object identifier reuse.
  private var database: MofuDatabase?
  private var kind: MofuActor?
  private var actorID: Data?
  private var request: AnyHashable?
  private var generation: UInt64 = 0
  private var task: Task<Void, Never>?
  @Published private var result: (UInt64, MofuQueryState<Value>)?

  func observe(_ request: some MofuRequest<Value>, database: MofuDatabase?, scope: MofuScope?) {
    let actorID = scope.map { Data($0.id.utf8) }
    guard
      self.database !== database || self.kind != scope?.kind || self.actorID != actorID
        || self.request != AnyHashable(request)
    else {
      return
    }
    task?.cancel()
    task = nil
    generation &+= 1
    self.database = database
    self.kind = scope?.kind
    self.actorID = actorID
    self.request = AnyHashable(request)
    guard let database else { return }
    let current = generation
    // Publishing from DynamicProperty.update() itself is unsafe. A new
    // generation hides the obsolete snapshot synchronously, before body.
    task = Task { [weak self] in
      guard !Task.isCancelled else { return }
      do {
        let values = scope?.watch(request) ?? database.watch(request)
        for try await value in values {
          guard !Task.isCancelled, self?.generation == current else { return }
          self?.result = (current, .ready(value))
        }
      } catch {
        guard !Task.isCancelled, self?.generation == current else { return }
        self?.result = (current, .failed(error))
      }
    }
  }

  var state: MofuQueryState<Value> {
    guard database != nil else {
      return .failed(MofuError.unavailable("Use .mofu(database) or .mofu(scope) on the parent view."))
    }
    guard let (key, state) = result, key == generation else { return .loading }
    return state
  }

  deinit { task?.cancel() }
}

/// A view-owned SQLite subscription. Supply a new request in the view's
/// initializer to change the filter. SwiftUI tears down the subscription
/// with its StateObject. Access $rows for loading and local read errors.
@MainActor
@propertyWrapper
public struct MofuQuery<Value: Equatable & Sendable>: @preconcurrency DynamicProperty {
  @Environment(\.mofuDatabase) private var database
  @Environment(\.mofuScope) private var scope
  @StateObject private var observer = QueryObserver<Value>()
  private let request: any MofuRequest<Value>
  private let initial: Value

  public init(wrappedValue: Value, _ request: some MofuRequest<Value>) {
    self.request = request
    self.initial = wrappedValue
  }

  public init<Element>(_ request: some MofuRequest<Value>) where Value == [Element] {
    self.init(wrappedValue: [], request)
  }

  public init<Element>(_ request: some MofuRequest<Value>) where Value == Element? {
    self.init(wrappedValue: nil, request)
  }

  public init(_ request: some MofuRequest<Value>) where Value == Int64 {
    self.init(wrappedValue: 0, request)
  }

  public init(_ request: MofuDeliveryRequest) where Value == MofuDelivery {
    self.init(wrappedValue: .empty, request)
  }

  public mutating func update() {
    observer.observe(request, database: database, scope: scope)
  }

  public var wrappedValue: Value {
    if case .ready(let value) = observer.state { return value }
    return initial
  }

  public var projectedValue: MofuQueryState<Value> { observer.state }
}
