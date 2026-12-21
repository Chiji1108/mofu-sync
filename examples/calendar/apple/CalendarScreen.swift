import CalendarSchema
import MofuSwiftUI
import MofuSync
import SwiftUI

public struct CalendarScreen: View {
  @Environment(\.mofuScope) private var account
  @MofuQuery private var calendar: CalendarSnapshot

  public init(dates: Range<MofuDate>) {
    _calendar = MofuQuery(wrappedValue: .empty, CalendarRequest(dates))
  }

  public var body: some View {
    if let error = $calendar.error {
      Text(error.localizedDescription)
    } else if $calendar.isLoading {
      ProgressView()
    } else {
      List {
        ForEach(calendar.days, id: \.row.id) { day in
          VStack(alignment: .leading) {
            Text(day.row.date.description)
            switch day.related {
            case .none:
              Text("No shift")
            case .unavailable:
              Text("Shift details unavailable")
            case .loaded(let shift):
              if let account {
                NavigationLink {
                  PatternEditor(pattern: shift, account: account)
                    .mofu(account)
                    .id(shift.id)
                    .id(account)
                } label: {
                  Text("\(shift.start.description) · \(shift.label)")
                }
              } else {
                Text(shift.label)
              }
            }
          }
        }
        Section("Coworkers") {
          ForEach(calendar.coworkers, id: \.id) { person in Text(person.name) }
        }
      }
    }
  }
}
