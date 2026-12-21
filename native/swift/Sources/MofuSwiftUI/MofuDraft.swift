import Foundation
import MofuSync
import SwiftUI

/// A view-owned edit session for an existing row. Supply a new StateObject
/// when the file, actor or primary key changes. A save commits locally.
/// Remote confirmation is tracked separately by the actor.
@MainActor
public final class MofuDraft<Row: MofuRecord>: ObservableObject {
  private let table: MofuTable<Row>
  private let database: MofuDatabase
  private let scope: MofuScope?
  private let autosave: Duration?
  private var original: Row
  private var scheduled: Task<Void, Never>?
  private var saving: Task<Void, any Error>?
  private var skipSchedule = false
  private var discarded: UInt64 = 0

  @Published public var value: Row {
    didSet {
      if !skipSchedule { schedule() }
    }
  }
  @Published public private(set) var isSaving = false
  @Published public private(set) var error: (any Error)?

  public var hasChanges: Bool {
    do { return try table.values(of: original) != table.values(of: value) } catch { return true }
  }

  public init(_ row: Row, in table: MofuTable<Row>, scope: MofuScope, autosave: Duration? = nil) {
    self.scope = scope
    self.database = scope.database
    self.table = table
    self.original = row
    self.value = row
    self.autosave = autosave
  }

  public init(_ row: Row, in table: MofuTable<Row>, database: MofuDatabase, autosave: Duration? = nil) {
    self.scope = nil
    self.database = database
    self.table = table
    self.original = row
    self.value = row
    self.autosave = autosave
  }

  public func binding<Value>(_ field: WritableKeyPath<Row, Value>) -> Binding<Value> {
    Binding(get: { self.value[keyPath: field] }, set: { self.value[keyPath: field] = $0 })
  }

  private func replace(_ row: Row) {
    skipSchedule = true
    value = row
    skipSchedule = false
  }

  private func schedule() {
    scheduled?.cancel()
    scheduled = nil
    guard let delay = autosave, hasChanges else { return }
    scheduled = Task { [weak self] in
      do {
        try await Task.sleep(for: delay)
        try Task.checkCancellation()
        self?.scheduled = nil
        try await self?.save()
      } catch {
        // Cancellation is expected while typing. Save failures are published.
      }
    }
  }

  /// Discard unsaved input and cancel the timer. An edit that already
  /// entered SQLite is allowed to finish. Cancel never writes a compensating
  /// change that could overwrite another editor.
  public func cancel() {
    scheduled?.cancel()
    scheduled = nil
    discarded &+= 1
    error = nil
    replace(original)
  }

  /// Adopt a fresh row after resolving a conflict or changing the selection.
  public func reset(to row: Row) async {
    cancel()
    _ = await saving?.result
    cancel()
    original = row
    replace(row)
  }

  public func save() async throws {
    scheduled?.cancel()
    scheduled = nil
    while let saving { try await saving.value }
    guard hasChanges else {
      error = nil
      return
    }
    try Task.checkCancellation()
    let base = original
    let submitted = value
    let generation = discarded
    let task = Task { @MainActor in
      defer {
        saving = nil
        isSaving = false
      }
      do {
        let save: @Sendable (MofuTransaction) throws -> Row = { [table] tx in
          try tx.saveChanges(in: table, from: base, to: submitted)
        }
        let stored: Row
        if let scope { stored = try await scope.write(save) } else { stored = try await database.write(save) }
        let next = try table.rebase(from: generation == discarded ? submitted : base, to: value, over: stored)
        original = stored
        replace(next)
        error = nil
      } catch {
        if generation == discarded { self.error = error }
        throw error
      }
    }
    saving = task
    isSaving = true
    try await task.value
  }

  deinit { scheduled?.cancel() }
}
