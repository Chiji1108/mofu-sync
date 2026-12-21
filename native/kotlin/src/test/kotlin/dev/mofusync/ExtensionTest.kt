package dev.mofusync

import dev.example.color.ColorCode
import dev.mofusync.escrow.*
import dev.mofusync.fieldbook.*
import dev.mofusync.orderedlist.*
import dev.mofusync.richtext.*
import dev.mofusync.spatial.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assume.assumeTrue

class ExtensionTest {
    @Test
    fun concurrentEdits() {
        val start = RichText().insert(0, "A😀B")
        val a = start.insert(1, "🐈", mapOf("bold" to "yes"))
        val b = start.delete(0, 3)
        assertEquals(a.merge(b), b.merge(a))
        assertEquals(listOf(RichText.Run("🐈", mapOf("bold" to "yes"))), a.merge(b).runs)
        val list = OrderedList().append("x").append("y").append("z")
        val id = list.items[1].id
        val head = list.move(id, 0)
        val tail = list.move(id, 2)
        assertEquals(head.merge(tail), tail.merge(head))
        assertEquals(3, head.merge(tail).items.size)
        assertEquals(listOf("x", "z"), tail.merge(list.remove(id)).values)
    }

    @Test
    fun extensionRoundTrip() = runBlocking {
        val base = System.getenv("MOFU_TEST_FIELD")
        assumeTrue(base != null)
        val shared = System.getenv("MOFU_INTEROP")
        val concurrent = System.getenv("MOFU_CONCURRENT")
        val room = shared ?: UUID.randomUUID().toString()
        if (shared == null) {
            val request =
                Request.Builder().url(base!!.removeSuffix("/sync") + "/prepare/$room").build()
            OkHttpClient().newCall(request).execute().use { check(it.isSuccessful) }
        }
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            // The concurrent test holds this request until the other native test binaries start.
            // Allow the full sync call budget while the relay deliberately withholds a response.
            val http =
                if (concurrent == null) OkHttpClient()
                else OkHttpClient.Builder().readTimeout(120, TimeUnit.SECONDS).build()
            val actor = MofuClient(db, base!!, http) { "tablet" }.actor(Sync.space, room)
            val page = db.from(Pages).where(Pages.id eq "one")
            val supply = db.from(Stock).where(Stock.id eq "coffee")
            if (shared == null) {
                val list = OrderedList().append("a").append("b").append("c")
                db.insert(
                    Pages,
                    PagesRow(
                        "one",
                        "field",
                        RichText().insert(0, "A😀B"),
                        list,
                        GeoPoint(0.0, 179.99),
                        space = room,
                    ),
                )
            }
            actor.sync()
            val before = page.all().single()
            assertFails { ColorCode("#00gg00") }
            assertEquals(
                when {
                    shared == null -> null
                    concurrent != null -> "#1A2B3C"
                    else -> "#DD5500"
                },
                before.accent?.hex,
            )
            assertEquals(
                if (shared == null || concurrent != null) "A😀B" else "A😀B🐈",
                before.body.text,
            )
            val across = GeoPoint(0.0, -179.99)
            assertEquals(1L, page.where(Pages.location.near(across, 2300.0)).count())
            assertEquals(0L, page.where(Pages.location.near(across, 2000.0)).count())
            assertEquals(
                1L,
                page.where(Pages.location within GeoBounds(-1.0, 1.0, 179.0, -179.0)).count(),
            )
            val quantity = supply.all().single().quantity
            assertEquals(3L, quantity.available("tablet"))
            assertFailsWith<InsufficientRights> { quantity.spend("tablet", 5, "bad") }
            val next = quantity.spend("tablet", 3, "tablet1")
            assertEquals(next, next.spend("tablet", 3, "tablet1"))
            val list = before.checklist
            val text =
                before.body
                    .format(1, 1, "link", "/url")
                    .insert(before.body.length, "東京", emptyMap())
            val changed = list.set(list.items.single { it.value == "b" }.id, "beta")
            db.atomic(Sync.space, room) {
                val color = if (concurrent == null) ColorCode("#22BB55") else before.accent
                update(
                    page,
                    Pages.body.set(text),
                    Pages.checklist.set(changed),
                    Pages.accent.set(color),
                )
                update(supply, Stock.quantity.set(next))
            }
            assertFails { page.update(Pages.body.set(before.body)) }
            actor.sync()
            if (concurrent != null) {
                // The first push was delivered twice. The relay lets this
                // last pull through when all three replicas have written.
                actor.sync()
                val final = page.all().single()
                assertEquals(listOf("beta", "a"), final.checklist.values)
                assertEquals("merged", final.title)
                assertEquals("#DD5500", final.accent?.hex)
                assertEquals(4L, supply.all().single().quantity.remaining)
                assertTrue(actor.pending().isEmpty)
                assertEquals(0, db.read("SELECT * FROM mofu_outcomes").size)
                java.io.File(concurrent).writeText(final.body.text)
                return@use
            }
            MofuDatabase.open(Sync.schema, identity = "demo").use { peer ->
                val reader = MofuClient(peer, base) { "reader" }.actor(Sync.space, room)
                reader.sync()
                val after = peer.from(Pages).all().single()
                assertEquals("#22BB55", after.accent?.hex)
                assertEquals(before.body.text + "東京", after.body.text)
                assertEquals("/url", after.body.runs.first { it.text == "😀" }.marks["link"])
                assertEquals(changed.values, after.checklist.values)
                assertEquals(next.remaining, peer.from(Stock).all().single().quantity.remaining)
                peer
                    .from(Stock)
                    .where(Stock.id eq "coffee")
                    .update(Stock.quantity.set(next.spend("desktop", 1, "bad")))
                reader.sync()
                assertEquals(next.remaining, peer.from(Stock).all().single().quantity.remaining)
                assertEquals(1, peer.failures().first().size)
            }
        }
    }
}
