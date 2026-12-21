fn main() -> std::io::Result<()> {
    let path = "../../packages/definition/proto/mofu/v1";
    println!("cargo:rerun-if-changed={path}");
    prost_build::Config::new()
        .protoc_executable(protoc_bin_vendored::protoc_bin_path().expect("protoc for this host"))
        .compile_protos(&[format!("{path}/sync.proto")], &[path])
}
