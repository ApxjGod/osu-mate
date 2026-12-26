/// Where osu!'s API is asked instead of at osu! itself, for tests. It's built in.
const OTHER_OSU: &str = "OSU_MATE_OAUTH_API_URL";

fn main() {
    let osu = std::env::var(OTHER_OSU).unwrap_or_default();
    println!("cargo:rustc-env={OTHER_OSU}={osu}\ncargo:rerun-if-env-changed={OTHER_OSU}\ncargo:rerun-if-changed=minacalc");

    // Etterna's calculator is C++. Guarded.cpp is what Rust calls: an exception that got out of C++ would end osu!mate
    let mut etterna = cc::Build::new();
    etterna.cpp(true).std("c++20").opt_level(2).warnings(false);
    etterna.define("NDEBUG", None).define("STANDALONE_CALC", None);
    etterna.includes(["minacalc", "minacalc/MinaCalc"]);
    etterna.files(["API.cpp", "Guarded.cpp", "MinaCalc/MinaCalc.cpp"].map(|file| format!("minacalc/{file}")));
    etterna.compile("minacalc");

    tauri_build::build();
}
