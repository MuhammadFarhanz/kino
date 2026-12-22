fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_gl.m");
        println!("cargo:rerun-if-changed=src/macos_media.m");
        cc::Build::new()
            .file("src/macos_gl.m")
            .file("src/macos_media.m")
            .flag("-fobjc-arc")
            .flag("-Wno-deprecated-declarations")
            .compile("kino_macos");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=OpenGL");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rustc-link-lib=framework=MediaPlayer");
        // Allow @rpath-linked libmpv dependencies (e.g. bundled Frameworks or IINA.app/mpv.app) to resolve automatically.
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
        println!("cargo:rustc-link-arg=-Wl,-rpath,/Applications/IINA.app/Contents/Frameworks");
        println!("cargo:rustc-link-arg=-Wl,-rpath,/Applications/mpv.app/Contents/MacOS/lib");
    }

    tauri_build::build()
}
