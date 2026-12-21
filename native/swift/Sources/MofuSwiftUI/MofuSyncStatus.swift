import MofuSync
import SwiftUI

/// The current network state for the actor in the environment. Observing it
/// does not open a connection. A local-only scope stays idle.
@MainActor @propertyWrapper
public struct MofuSyncStatus: @preconcurrency DynamicProperty {
  @Environment(\.mofuScope) private var scope
  @StateObject private var observer = StatusObserver()

  public init() {}
  public mutating func update() { observer.observe(scope?.actor) }
  public var wrappedValue: SyncStatus { observer.status }
}

@MainActor
private final class StatusObserver: ObservableObject {
  private var actor: SyncedActor?
  private var task: Task<Void, Never>?
  private var generation: UInt64 = 0
  @Published private var latest: (UInt64, SyncStatus)?

  func observe(_ actor: SyncedActor?) {
    guard self.actor !== actor else { return }
    task?.cancel()
    task = nil
    self.actor = actor
    generation &+= 1
    guard let actor else { return }
    let token = generation
    task = Task { [weak self] in
      for await value in await actor.statuses() {
        guard !Task.isCancelled, self?.generation == token else { return }
        self?.latest = (token, value)
      }
    }
  }

  var status: SyncStatus {
    guard let (token, value) = latest, token == generation else { return .idle }
    return value
  }

  deinit { task?.cancel() }
}
