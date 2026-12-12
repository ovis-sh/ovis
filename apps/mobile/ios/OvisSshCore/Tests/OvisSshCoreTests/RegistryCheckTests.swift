import Foundation
import XCTest
@testable import OvisSshCore

/// Android's RegistryCheckTest: the bridge registry read as Ovis on a PC reads it, and what the phone refuses before it sends anything there.
final class RegistryCheckTests: XCTestCase {
    private let bridges = "/Users/me/.config/herdr-web-ui/bridges"

    private func refusal(_ answer: String) -> SshFailure? {
        do {
            try RegistryCheck.require(answer)
            return nil
        } catch let refused as SshFailure {
            return refused
        } catch {
            XCTFail("\(error)")
            return nil
        }
    }

    func testRefusesEveryPathThePcFoundUnsafeAndNamesIt() {
        // what the script prints for a registration writable by anyone, a link, writable by a group that is not the
        // account's own, carrying an ACL (`ls` marks `+`), or whose open file is not the one its path names
        for path in [bridges + "/world.json", bridges + "/link.json", bridges, bridges + "/acl.json", bridges + "/swapped.json"] {
            let refused = refusal("Darwin\narm64\nUNSAFE \(path)\nlauncher=launchd\n")
            XCTAssertEqual(refused?.kind, "registry-unsafe", path)
            XCTAssertEqual(refused?.message, path)
            XCTAssertEqual(refused?.command, path)
        }
    }

    func testRefusesAHomeFolderOthersMayChangeWithTheCommandThatFixesIt() {
        let refused = refusal("Darwin\narm64\nHOMEUNSAFE /Users/me\nlauncher=launchd\n")
        XCTAssertEqual(refused?.kind, "home-unsafe")
        XCTAssertEqual(refused?.message, "/Users/me")
        XCTAssertEqual(refused?.command, "chmod g-w,o-w ~")
        XCTAssertEqual(refusal("UNSAFE \(bridges)\nHOMEUNSAFE /Users/me\n")?.kind, "home-unsafe")
    }

    func testRefusesAPathTheAccountsGroupMayWrite() {
        XCTAssertEqual(refusal("Linux\nx86_64\nGROUPWRITE \(bridges)/a1.json\n")?.message, bridges + "/a1.json")
    }

    func testNamesTheUnsafePathBeforeAGroupWritableOne() {
        XCTAssertEqual(refusal("GROUPWRITE \(bridges)/a.json\nUNSAFE \(bridges)/b.json\n")?.message, bridges + "/b.json")
    }

    func testTakesAnAnswerWithNothingUnsafe() {
        XCTAssertNil(refusal("Linux\nx86_64\nD {\"port\":7317,\"pid\":1}\nlauncher=plugin\n"))
        XCTAssertNil(refusal("Linux\nx86_64\nUNSAFE \nlauncher=none\n"))
    }

    #if os(macOS)
    /// `command` (the phone's registry read by default) run by this machine's sh with a fresh HOME after `setup`, an old
    /// bridge's registration of port 7317 at the old path in place; `$$` is a live PID there.
    private func read(_ setup: String, _ command: String = RegistryCheck.read) throws -> String {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("ovis-registry-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let script = "umask 077; chmod 700 \"$HOME\"; r=\"$HOME/.config/herdr-web-ui/bridges\"; mkdir -p \"$r\"; " +
            "printf '{\"port\":7317,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}' \"$$\" > \"$r/a1.json\"; " +
            setup + "; " + command
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", script]
        process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        let out = Pipe()
        process.standardOutput = out
        try process.run()
        let answer = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        let real = home.resolvingSymlinksInPath().path
        return answer.replacingOccurrences(of: "/private" + home.path, with: "~").replacingOccurrences(of: real, with: "~").replacingOccurrences(of: home.path, with: "~")
    }

    func testReadsARegistrationOnlyItsAccountMayWrite() throws {
        let answer = try read("true")
        XCTAssertNil(refusal(answer), answer)
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + answer).port, 7317, answer)
    }

    func testRefusesARegistrationAnyoneMayWrite() throws {
        XCTAssertEqual(refusal(try read("chmod 666 \"$r/a1.json\""))?.message, "~/.config/herdr-web-ui/bridges/a1.json")
    }

    func testRefusesABridgesFolderAnyoneMayWrite() throws {
        XCTAssertEqual(refusal(try read("chmod 777 \"$r\""))?.message, "~/.config/herdr-web-ui/bridges")
    }

    func testRefusesARegistrationThatIsALink() throws {
        let answer = try read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"")
        XCTAssertEqual(refusal(answer)?.message, "~/.config/herdr-web-ui/bridges/a1.json")
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + answer).port, 0, answer)
    }

    /// What the PC's strict read of the new folder prints, stood in for: a live registration of port 7400.
    private let newLive = "printf '{\"port\":7400,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}\\n' \"$$\""
    private let newDead = "printf '{\"port\":7400,\"pid\":2147483646}\\n'"
    private let newUnsafe = "printf 'UNSAFE %s\\n' \"$HOME/.ovis/bridges\""
    private let homeUnsafe = "printf 'HOMEUNSAFE %s\\n' \"$HOME\""

    func testAHomeFolderOthersMayChangeRefusesAndTheOldPathIsNotTried() throws {
        let answer = try read("true", RegistryCheck.reading(homeUnsafe))
        XCTAssertEqual(refusal(answer)?.kind, "home-unsafe", answer)
        XCTAssertEqual(refusal(answer)?.message, "~")
        XCTAssertFalse(answer.contains("7317"), answer)
    }

    func testTakesTheNewFoldersRegistrationAndNeverTheOldOne() throws {
        let answer = try read("true", RegistryCheck.reading(newLive))
        XCTAssertNil(refusal(answer), answer)
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + answer).port, 7400, answer)
        XCTAssertFalse(answer.contains("7317"), answer)
    }

    func testANewFolderWhoseBridgeIsGoneStillKeepsTheOldPathUnread() throws {
        let answer = try read("true", RegistryCheck.reading(newDead))
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + answer).port, 0, answer)
    }

    func testAnUnsafeNewFolderRefusesWithItsPathAndTheOldPathIsNotTried() throws {
        let answer = try read("true", RegistryCheck.reading(newUnsafe))
        XCTAssertEqual(refusal(answer)?.message, "~/.ovis/bridges")
        XCTAssertFalse(answer.contains("7317"), answer)
    }

    func testWithNoNewRegistrationTheOldPathIsReadWithTodaysChecks() throws {
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + (try read("true", RegistryCheck.reading("true")))).port, 7317)
        // an old bridge's registration others may write is still read, as the phones read it before the new folder
        let shared = try read("chmod 666 \"$r/a1.json\"", RegistryCheck.reading("true"))
        XCTAssertNil(refusal(shared), shared)
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + shared).port, 7317, shared)
        let linked = try read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"", RegistryCheck.reading("true"))
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + linked).port, 0, linked)
    }

    /// A Mac account's login shell is zsh, where a glob that matches nothing ends the whole command: an old registry
    /// folder with no registration must still let the rest of the discovery (the launcher test) run.
    func testAnEmptyOldRegistryLetsAZshLoginShellGoOn() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("ovis-registry-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home.appendingPathComponent(".config/herdr-web-ui/bridges"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        process.arguments = ["-f", "-c", RegistryCheck.reading("true") + "echo launcher=launchd"]
        process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        let out = Pipe()
        process.standardOutput = out
        try process.run()
        let answer = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        XCTAssertEqual(SshCommands.parseDiscovery("Darwin\narm64\n" + answer).launcher, "launchd", answer)
    }
    #endif
}
