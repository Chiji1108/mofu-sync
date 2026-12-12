import SQLiteData

// The same tables as the server's, as SQLiteData tables. Each has one
// column the server's does not: the workspace a row belongs to, since this
// device holds every workspace the person is in.

@Table("tasks")
struct Task: Identifiable {
  let id: String
  var workspace: String
  var title = ""
  var assignee: String?
  var notes: String?
  var done = false
  var votes = 0
}

@Table("messages")
struct Message: Identifiable {
  let id: String
  var workspace: String
  var channelID: String
  var author: String
  var body: String
}

// The key is the three columns together, declared where the table is created.
@Table("reactions")
struct Reaction {
  var messageID: String
  var userID: String
  var emoji: String
  var workspace: String
}
