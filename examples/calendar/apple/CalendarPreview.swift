import CalendarSchema
import Foundation
import MofuSwiftUI
import MofuSync
import SwiftUI

/// An isolated, editable database per preview or test. The scope retains it.
public struct SampleCalendar: Sendable {
  public let account: MofuScope
  public let dates: Range<MofuDate>

  public init() async throws {
    let db = try MofuDatabase(schema: Sync.schema)
    let account = try db.account("sample")
    let start = try MofuDate("2028-02-28")
    let shift = PatternID.random()
    let updated = Date(timeIntervalSince1970: 0)
    try await account.atomic { tx in
      try tx.insertPatterns(id: shift, label: "Morning", start: MofuTime("08:30:00"))
      try tx.insertPatternOrder(pattern: shift, position: 1)
      try tx.insertDays(id: .random(), date: start, pattern: shift, updatedAt: updated)
      try tx.insertDays(id: .random(), date: MofuDate("2028-02-29"), updatedAt: updated)
      try tx.insertDays(id: .random(), date: MofuDate("2028-03-01"), pattern: .random(), updatedAt: updated)
      try tx.insertRepeats(id: .random(), pattern: shift, first: start, intervalDays: 7)
      try tx.insertCoworkers(id: .random(), name: "Sam")
    }
    self.account = account
    self.dates = start..<(try MofuDate("2028-03-02"))
  }
}

private struct CalendarPreview: View {
  @State private var sample: SampleCalendar?
  @State private var error: String?

  var body: some View {
    if let sample {
      NavigationStack {
        CalendarScreen(dates: sample.dates)
          .navigationTitle("Schedule")
      }
      .mofu(sample.account)
    } else if let error {
      Text(error)
    } else {
      ProgressView().task {
        do {
          sample = try await SampleCalendar()
        } catch {
          self.error = error.localizedDescription
        }
      }
    }
  }
}

#Preview("Local calendar") { CalendarPreview() }
