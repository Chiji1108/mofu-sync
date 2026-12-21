import ExampleColor
import FieldbookSchema
import Foundation
import MofuEscrow
import MofuOrderedList
import MofuRichText
import MofuSpatial
import MofuSync
import Testing

private let fieldServer = ProcessInfo.processInfo.environment["MOFU_TEST_FIELD"].flatMap(URL.init(string:))

@Test func concurrentDocuments() throws {
  let base = try RichText("A😀B")
  let a = try base.inserting("🐈", at: 1, marks: ["bold": "yes"])
  let b = try base.deleting(0..<3)
  #expect(try a.merged(with: b).runs == [.init(text: "🐈", marks: ["bold": "yes"])])
  #expect(try b.merged(with: a) == a.merged(with: b))
  let list = try OrderedList().appending("x").appending("y").appending("z")
  let id = list.items[1].id
  let head = try list.moving(id, to: 0)
  let tail = try list.moving(id, to: 2)
  #expect(try head.merged(with: tail).items.count == 3)
  #expect(try head.merged(with: tail) == tail.merged(with: head))
  #expect(try tail.merged(with: list.removing(id)).values == ["x", "z"])
}

@Test(.enabled(if: fieldServer != nil), .timeLimit(.minutes(1)))
func extensionRoundTrip() async throws {
  let server = try #require(fieldServer)
  let shared = ProcessInfo.processInfo.environment["MOFU_INTEROP"]
  let room = shared ?? UUID().uuidString
  if shared == nil {
    let (_, response) = try await URLSession.shared.data(
      from: server.deletingLastPathComponent().appending(path: "prepare/" + room))
    try #require((response as? HTTPURLResponse)?.statusCode == 200)
  }
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let client = try MofuClient(database: db, server: server) { "phone" }
  let actor = try client.actor(Sync.space, room)
  let page = db.from(Pages.table).where(Pages.id.eq("one"))
  let supply = db.from(Stock.table).where(Stock.id.eq("coffee"))
  if shared == nil {
    let list = try OrderedList().appending("a").appending("b").appending("c")
    let point = try GeoPoint(latitude: 0, longitude: 179.99)
    try await db.insert(
      PagesRow(id: "one", title: "field", body: RichText("A😀B"), checklist: list, location: point, space: room),
      into: Pages.table)
  }
  try await actor.sync()
  let before = try #require(try await page.first())
  #expect(before.accent?.hex == (shared == nil ? nil : "#1A2B3C"))
  #expect(throws: MofuError.self) { _ = try ColorCode("#00gg00") }
  #expect(before.body.length == 3)
  let across = try GeoPoint(latitude: 0, longitude: -179.99)
  #expect(try await page.where(Pages.location.near(across, metres: 2300)).count() == 1)
  #expect(try await page.where(Pages.location.near(across, metres: 2000)).count() == 0)
  let box = try GeoBounds(south: -1, north: 1, west: 179, east: -179)
  #expect(try await page.where(Pages.location.within(box)).count() == 1)
  let quantity = try #require(try await supply.first()).quantity
  #expect(quantity.available(on: "phone") == 4)
  #expect(throws: EscrowError.insufficientRights(available: 4)) {
    try quantity.spending(5, on: "phone", requestID: "tooMuch")
  }
  let next = try quantity.spending(2, on: "phone", requestID: "phone1")
  #expect(try next.spending(2, on: "phone", requestID: "phone1") == next)
  let list = before.checklist
  let text = try before.body.formatting(0..<1, mark: "bold", value: "yes").inserting("🐈", at: 3, marks: [:])
  try await db.atomic(Sync.space, room) { tx in
    try tx.update(
      page, Pages.body.set(text), Pages.checklist.set(list.moving(list.items[0].id, to: 2)),
      Pages.accent.set(ColorCode("#DD5500")))
    try tx.update(supply, Stock.quantity.set(next))
  }
  await #expect(throws: MofuError.self) { try await page.update(Pages.body.set(before.body)) }
  if let output = ProcessInfo.processInfo.environment["MOFU_CONCURRENT"] {
    // The relay consumes the committed result and returns 503. The next
    // visit has to recover the receipt, including the atomic stock change.
    do {
      try await actor.sync(retries: 0)
      Issue.record("Expected the relay to lose the acknowledgement.")
    } catch MofuError.http(503, _, _) {}
    #expect(try await actor.pending().count == 2)
    try await actor.sync()
    let final = try #require(try await page.first())
    #expect(final.checklist.values == ["beta", "a"])
    #expect(final.title == "merged")
    #expect(final.accent?.hex == "#DD5500")
    #expect(try await supply.first()?.quantity.remaining == 4)
    #expect(try await db.failures().isEmpty)
    #expect(try await actor.pending().isEmpty)
    try final.body.text.write(toFile: output, atomically: true, encoding: .utf8)
    return
  }
  try await actor.sync()
  let other = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let second = try MofuClient(database: other, server: server) { "reader" }
  let reader = try second.actor(Sync.space, room)
  try await reader.sync()
  let after = try #require(try await other.from(Pages.table).first())
  #expect(after.body.text == "A😀B🐈")
  #expect(after.accent?.hex == "#DD5500")
  #expect(after.body.runs.first?.marks == ["bold": "yes"])
  #expect(after.checklist.values == ["b", "c", "a"])
  #expect(try await other.from(Stock.table).first()?.quantity.remaining == 8)
  try await other.from(Stock.table).where(Stock.id.eq("coffee")).update(
    Stock.quantity.set(next.spending(1, on: "phone", requestID: "bad")))
  try await reader.sync()
  #expect(try await other.from(Stock.table).first()?.quantity.remaining == 8)
  #expect(try await other.failures().count == 1)
}
