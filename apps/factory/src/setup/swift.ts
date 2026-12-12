// Swift without Xcode (doc 11 §3): Command Line Tools, the 26.5 SDK (27 lacks the SwiftUI macro
// plugin), Swift Testing only, one test target, and SwiftPM's and the compiler's own sandbox off
// inside Seatbelt (the compiler runs its macro plugin server under sandbox-exec).
export const CLT = '/Library/Developer/CommandLineTools';
export const SDK = `${CLT}/SDKs/MacOSX26.5.sdk`;

const swift = (args: string) => `SDKROOT=${SDK} swift ${args}`;

export const swiftCommands = {
  setup: swift('package --disable-sandbox resolve'),
  typecheck: swift('build --disable-sandbox -Xswiftc -disable-sandbox --build-tests'),
  test: 'scripts/test.sh --disable-sandbox',
  step_timeout_seconds: 1200,
};

export const swiftPolicy = {
  pr_and_integration: {
    auto_merge: { require_human_approval_on_paths: ['Package.swift', 'scripts/**', 'CLAUDE.md'] },
  },
};

/** A Swift identifier from a project name: "my-app" gives "MyApp". */
export const swiftName = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join('')
    .replace(/^\d+/, '') || 'App';

/** Skeleton files of a SwiftUI app for macOS, path to content. */
export function swiftSkeleton(name: string): Record<string, string> {
  const n = swiftName(name);
  return {
    'Package.swift': `// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "${n}",
    platforms: [.macOS(.v26)],
    products: [.executable(name: "${n}", targets: ["${n}App"])],
    targets: [
        .target(name: "${n}Core"),
        .executableTarget(name: "${n}App", dependencies: ["${n}Core"]),
        // One test target only: SwiftPM passes the swift-testing macro plugin to just one test target.
        .testTarget(name: "${n}Tests", dependencies: ["${n}Core"]),
    ]
)
`,
    [`Sources/${n}Core/${n}Core.swift`]: `public enum ${n}Core {
    public static let name = "${n}"
}
`,
    [`Sources/${n}App/${n}App.swift`]: `import SwiftUI
import ${n}Core

@main
struct ${n}App: App {
    var body: some Scene {
        WindowGroup { Text(${n}Core.name).padding() }
    }
}
`,
    [`Tests/${n}Tests/${n}CoreTests.swift`]: `import Testing
@testable import ${n}Core

@Test func name() {
    #expect(${n}Core.name == "${n}")
}
`,
    'scripts/test.sh': `#!/usr/bin/env bash
# Runs the tests. SwiftPM sometimes loses the swift-testing macro plugin;
# then the build cache is cleared and the tests run again, up to three times.
set -uo pipefail
cd "$(dirname "$0")/.."
export SDKROOT="\${SDKROOT:-${SDK}}"
# The compiler runs the macro plugin server under sandbox-exec, which fails inside another sandbox.
[[ " $* " == *" --disable-sandbox "* ]] && set -- "$@" -Xswiftc -disable-sandbox

run() { swift test "$@" 2>&1 | tee .test.log | grep -E "^(✔|✘|Test run)|error: " ; }

for attempt in 1 2 3; do
    run "$@"
    if grep -q "Test run with" .test.log || ! grep -q "TestingMacros" .test.log; then break; fi
    echo "→ macro plugin missing, rebuilding ($attempt/3) …"
    rm -rf .build
done
grep -q "Test run with .* passed" .test.log
status=$?
rm -f .test.log
exit $status
`,
    'CLAUDE.md': `# CLAUDE.md

${n}: SwiftUI app for macOS 26, built with the Command Line Tools, without Xcode.

- Build: \`SDKROOT=${SDK} swift build --disable-sandbox\`
- Tests: \`scripts/test.sh --disable-sandbox\` (Swift Testing; retries once when the macro plugin is missing)
- Always pass \`--disable-sandbox\`: the factory already runs every command in a sandbox, and a second one fails.
- No XCTest, no xcodebuild, no .xcodeproj. One test target (\`${n}Tests\`); add new test files there.
- Logic goes into \`${n}Core\` so it can be tested; \`${n}App\` holds only the SwiftUI shell.
- PRD and mockups live in \`docs/\`.
`,
  };
}

export const SWIFT_GITIGNORE = [
  '.DS_Store',
  '.build/',
  '.swiftpm/',
  'DerivedData/',
  'build/',
  '*.app',
  '.test.log',
];
