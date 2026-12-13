// The same tables as the server's, as SeaORM entities. Each has one column
// the server's does not: the workspace a row belongs to, since this device
// holds every workspace the person is in.

pub mod task {
    use sea_orm::entity::prelude::*;

    #[sea_orm::model]
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "tasks")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: String,
        pub workspace: String,
        pub title: String,
        pub assignee: Option<String>,
        #[sea_orm(default_value = false)]
        pub done: bool,
        #[sea_orm(default_value = 0)]
        pub votes: i64,
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod message {
    use sea_orm::entity::prelude::*;

    #[sea_orm::model]
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "messages")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: String,
        pub workspace: String,
        #[sea_orm(column_name = "channelId")]
        pub channel_id: String,
        pub author: String,
        pub body: String,
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod reaction {
    use sea_orm::entity::prelude::*;

    #[sea_orm::model]
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "reactions")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        #[sea_orm(column_name = "messageId")]
        pub message_id: String,
        #[sea_orm(primary_key, auto_increment = false)]
        #[sea_orm(column_name = "userId")]
        pub user_id: String,
        #[sea_orm(primary_key, auto_increment = false)]
        pub emoji: String,
        pub workspace: String,
    }

    impl ActiveModelBehavior for ActiveModel {}
}

// A file of a message: a photo, a video, a recording, a document. The row
// holds references, as JSON; the bytes are in this machine's files, or on
// the server, or both. Both may be null: the row is here before its bytes.
pub mod file {
    use sea_orm::entity::prelude::*;

    #[sea_orm::model]
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "files")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: String,
        pub workspace: String,
        #[sea_orm(column_name = "messageId")]
        pub message_id: String,
        pub kind: String,
        pub file: Option<String>,
        pub poster: Option<String>,
    }

    impl ActiveModelBehavior for ActiveModel {}
}
