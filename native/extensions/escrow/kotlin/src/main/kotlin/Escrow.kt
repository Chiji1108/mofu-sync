package dev.mofusync.escrow

import dev.mofusync.Codec
import kotlinx.serialization.json.Json

class InsufficientRights(val available: Long) :
    IllegalStateException("Only $available units are allocated to this installation")

/**
 * Immutable server-issued rights. The cached total is informational. Only available(installation)
 * is safe to spend while disconnected.
 */
class Escrow private constructor(private val ledger: Map<String, String>) {
    companion object {
        val codec =
            Codec<Escrow>(
                { Json.encodeToString<Map<String, String>>(it.ledger.toSortedMap()) },
                {
                    Escrow(Json.decodeFromString<Map<String, String>>(it as String))
                },
            )
        private val identifier = Regex("[a-zA-Z0-9_-]{1,96}")

        private fun safe(n: Long) = n.also { require(it in 0..9_007_199_254_740_991L) }

        private fun decimal(s: String) = safe(s.toLong().also { require(it.toString() == s) })

        private fun event(s: String) =
            Json.decodeFromString<List<String>>(s).also { require(it.size == 4) }
    }

    val capacity = decimal(ledger.getValue("capacity"))
    val remaining: Long
    val unallocated: Long
    private val grants = mutableMapOf<String, Long>()
    private val used = mutableMapOf<String, Long>()

    init {
        var allocated = 0L
        var spent = 0L
        var returned = 0L
        var restocked = 0L
        val intervals = mutableMapOf<String, MutableList<Pair<Long, Long>>>()
        for ((key, raw) in ledger) {
            if (key == "capacity") continue
            require(key.startsWith("op:") && identifier.matches(key.drop(3)))
            val (kind, device, cursor, amount) = event(raw)
            val offset = decimal(cursor)
            val units = decimal(amount)
            require(units > 0)
            if (kind == "refill") {
                require(device.isEmpty() && offset == 0L)
                restocked = safe(restocked + units)
                continue
            }
            require(identifier.matches(device))
            when (kind) {
                "grant" -> {
                    require(offset == 0L)
                    allocated = safe(allocated + units)
                    grants[device] = (grants[device] ?: 0L) + units
                }
                "spend",
                "release" -> {
                    intervals.getOrPut(device) { mutableListOf() }.add(offset to units)
                    if (kind == "spend") spent = safe(spent + units)
                    else returned = safe(returned + units)
                }
                else -> error("Unknown escrow operation")
            }
        }
        for ((device, entries) in intervals) {
            var cursor = 0L
            for ((offset, units) in entries.sortedBy { it.first }) {
                require(offset == cursor) {
                    "Escrow interval has already been used or is out of order"
                }
                cursor = safe(offset + units)
            }
            require(cursor <= (grants[device] ?: 0L))
            used[device] = cursor
        }
        require(restocked <= spent)
        remaining = safe(capacity - (spent - restocked))
        unallocated = safe(remaining - (allocated - spent - returned))
    }

    fun available(installation: String) = (grants[installation] ?: 0L) - (used[installation] ?: 0L)

    fun spend(installation: String, units: Long, requestId: String) =
        use("spend", installation, units, requestId)

    fun release(installation: String, units: Long, requestId: String) =
        use("release", installation, units, requestId)

    private fun use(kind: String, device: String, units: Long, request: String): Escrow {
        require(units > 0 && identifier.matches(device) && identifier.matches(request))
        val key = "op:$request"
        ledger[key]?.let {
            val old = event(it)
            require(old[0] == kind && old[1] == device && old[3] == units.toString()) {
                "Conflicting request id"
            }
            return this
        }
        if (units > available(device)) throw InsufficientRights(available(device))
        val parts = listOf(kind, device, (used[device] ?: 0L).toString(), units.toString())
        return Escrow(ledger + (key to Json.encodeToString(parts)))
    }

    override fun equals(other: Any?) = other is Escrow && ledger == other.ledger

    override fun hashCode() = ledger.hashCode()
}
