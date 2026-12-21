package dev.example.color

import dev.mofusync.Codec

data class ColorCode(val hex: String) {
    init {
        require(format.matches(hex)) { "Expected #RRGGBB" }
    }

    companion object {
        private val format = Regex("#[0-9A-F]{6}")
        val codec = Codec<ColorCode>({ it.hex }, { ColorCode(it as String) })
    }
}
