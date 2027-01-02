fn main() {
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=native/SpeechInput.swift");
    println!("cargo:rerun-if-changed=native/WeatherLocation.swift");
    println!("cargo:rerun-if-changed=native/NativeControls.swift");
    println!("cargo:rerun-if-changed=native/CommandPanel.swift");
    println!("cargo:rerun-if-changed=native/WindowPicker.swift");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let out = std::env::var("OUT_DIR").unwrap();
        let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap();
        let arch = if arch == "aarch64" { "arm64" } else { &arch };
        let target = format!("{arch}-apple-macosx14.0");
        let status = std::process::Command::new("xcrun")
            .args([
                "swiftc",
                "-swift-version",
                "5",
                "-O",
                "-module-cache-path",
                &format!("{out}/swift-cache"),
                "-emit-library",
                "-static",
                "-module-name",
                "T2ESpeech",
                "-target",
                &target,
                "native/SpeechInput.swift",
                "native/WeatherLocation.swift",
                "native/NativeControls.swift",
                "native/CommandPanel.swift",
                "native/WindowPicker.swift",
                "-o",
                &format!("{out}/libt2e_speech.a"),
            ])
            .status()
            .expect("Swift compiler is required for voice input");
        assert!(status.success(), "Speech input compilation failed");
        let swift_version = std::process::Command::new("xcrun")
            .args(["swiftc", "--version"])
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
            .unwrap_or_default();
        let release = swift_version
            .split("Swift version ")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .unwrap_or_default();
        let mut parts = release
            .split('.')
            .map(|part| part.parse::<u32>().unwrap_or(0));
        let known = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
        if known < (6, 2) {
            println!("cargo:warning=Swift {release} does not know macOS 26: voice input uses the older recognizer only and the overlay has no system glass (needs Xcode 26 or later).");
        }
        println!("cargo:rustc-link-search=native={out}");
        println!("cargo:rustc-link-lib=static=t2e_speech");
        let swift = std::process::Command::new("xcrun")
            .args(["--find", "swiftc"])
            .output()
            .unwrap();
        let swift = std::path::PathBuf::from(String::from_utf8(swift.stdout).unwrap().trim());
        let libs = swift
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("lib/swift/macosx");
        println!("cargo:rustc-link-search=native={}", libs.display());
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
        for framework in [
            "AVFoundation",
            "AVFAudio",
            "Speech",
            "Foundation",
            "CoreLocation",
            "ApplicationServices",
            "AppKit",
            "Carbon",
            "WebKit",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
