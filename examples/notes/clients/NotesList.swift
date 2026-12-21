import MofuSwiftUI
import MofuSync
import NotesSchema
import SwiftUI

struct NotesList: View {
  @MofuQuery(Notes.table.orderBy(Notes.title.asc)) private var notes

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
    NotesList().mofu(home)
  }
}
