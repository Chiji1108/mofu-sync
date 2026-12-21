import Foundation

/// The same SQL as Kotlin and Rust. Each section holds one prepared statement.
public enum Statements {
  public static func load(_ name: String) throws -> String {
    let url = Bundle.module.resourceURL!.appending(path: "mofu/\(name).sql")
    return try String(contentsOf: url, encoding: .utf8)
  }
}
