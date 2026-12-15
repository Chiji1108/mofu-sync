package dev.mofusync.example.workspace

import androidx.room3.ColumnInfo
import androidx.room3.Dao
import androidx.room3.Database
import androidx.room3.Entity
import androidx.room3.Insert
import androidx.room3.PrimaryKey
import androidx.room3.Query
import androidx.room3.RoomDatabase
import dev.mofusync.room.MofuRow
import kotlinx.coroutines.flow.Flow

// The same tables as the server's, as Room entities. Each has one column
// the server's does not: the workspace a row belongs to, since this device
// holds every workspace the person is in.

@Entity(tableName = "tasks")
data class TaskEntity(
    @PrimaryKey val id: String,
    val workspace: String,
    val title: String,
    val assignee: String?,
    @ColumnInfo(defaultValue = "0") val done: Boolean = false,
    @ColumnInfo(defaultValue = "0") val votes: Long = 0,
)

@Entity(tableName = "messages")
data class MessageEntity(
    @PrimaryKey val id: String,
    val workspace: String,
    val channelId: String,
    val author: String,
    val body: String,
)

@Entity(tableName = "reactions", primaryKeys = ["messageId", "userId", "emoji"])
data class ReactionEntity(
    val messageId: String,
    val userId: String,
    val emoji: String,
    val workspace: String,
)

// A file of a message: a photo, a video, a recording, a document. The row
// holds references, as JSON; the bytes are in this device's files, or on
// the server, or both. The row may be here before its bytes.
@Entity(tableName = "files")
data class FileEntity(
    @PrimaryKey val id: String,
    val workspace: String,
    val messageId: String,
    val kind: String,
    val file: String,
    val poster: String? = null,
)

@Dao
interface FileDao {
    // The message and its file are written as one transaction.
    @Insert
    suspend fun insert(message: MessageEntity, file: FileEntity)
}

@Dao
interface MessageDao {
    @Insert
    suspend fun insert(message: MessageEntity)

    // In the order they reached the server, and last what it has not confirmed.
    @Query(
        """
        SELECT m.* FROM messages m
        LEFT JOIN mofu_rows r
          ON r.actor = m.workspace AND r."table" = 'messages' AND r."key" = quote(m.id)
        WHERE m.channelId = :channel
        ORDER BY r.arrival NULLS LAST
        """
    )
    fun inChannel(channel: String): Flow<List<MessageEntity>>

    // Those with a change the server has not answered.
    @Query(
        """
        SELECT m.id FROM messages m
        JOIN mofu_rows r
          ON r.actor = m.workspace AND r."table" = 'messages' AND r."key" = quote(m.id)
        WHERE m.channelId = :channel AND r.pending IS NOT NULL
        """
    )
    fun waiting(channel: String): Flow<List<String>>
}

@Database(
    // The app's own, and the one table of Mofu's that its queries read.
    entities = [TaskEntity::class, MessageEntity::class, ReactionEntity::class, FileEntity::class, MofuRow::class],
    version = 1,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun messages(): MessageDao
    abstract fun files(): FileDao
}
