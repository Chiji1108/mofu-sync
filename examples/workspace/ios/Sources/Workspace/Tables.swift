import MofuSQLiteData
import SQLiteData

// The same tables as the server's, as SQLiteData tables. Each has one
// column the server's does not: the workspace a row belongs to, since this
// device holds every workspace the person is in. A column is named as
// the sync definition names it; Mofu checks that when it starts.

@Table("tasks")
struct Task: Identifiable {
  let id: String
  var workspace: String
  var title = ""
  var assignee: String?
  var done = false
  var votes = 0
}

@Table("messages")
struct Message: Identifiable {
  let id: String
  var workspace: String
  @Column("channelId") var channelID: String
  var author: String
  var body: String
}

// The key is the three columns together, declared where the table is created.
@Table("reactions")
struct Reaction {
  @Column("messageId") var messageID: String
  @Column("userId") var userID: String
  var emoji: String
  var workspace: String
}

// A file of a message: a photo, a video, a recording, a document. The row
// holds references; the bytes are in this device's files, or on the server,
// or both. Both may be nil: the row is here before its bytes are.
@Table("files")
struct File: Identifiable {
  let id: String
  var workspace: String
  @Column("messageId") var messageID: String
  var kind: String
  @Column(as: Reference.JSONRepresentation?.self) var file: Reference?
  @Column(as: Reference.JSONRepresentation?.self) var poster: Reference?
}
