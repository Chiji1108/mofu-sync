import MofuSwiftUI
import MofuSync
import NotesSchema
import SwiftUI

struct NotesList: View {
  @State private var term = ""

  var body: some View {
    Results(term).searchable(text: $term)
  }
}

private struct Results: View {
  @MofuQuery private var notes: [NotesRow]

  init(_ term: String) {
    let rows = Notes.table.orderBy(Notes.title.asc)
    _notes = MofuQuery(term.isEmpty ? rows : rows.where(Notes.search(term)))
  }

  var body: some View {
    if let error = $notes.error {
      Text(error.localizedDescription)
    } else if $notes.isLoading {
      ProgressView()
    } else {
      List(notes, id: \.id) { note in
        Text("\(note.title) · \(note.views)")
      }
    }
  }
}

struct NotebookScreen: View {
  let home: MofuScope

  var body: some View {
    NotesList().mofu(home).id(home)
  }
}
