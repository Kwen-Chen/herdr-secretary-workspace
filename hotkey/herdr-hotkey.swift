import Cocoa
import Carbon.HIToolbox

let targetBundleID = "dev.herdr.app"
let targetAppPath = "/Applications/Herdr.app"

struct HotkeyConfig {
    let label: String
    let keyCode: UInt32
    let modifiers: UInt32
    let toggle: Bool
}

let keyMap: [String: UInt32] = [
    "a": UInt32(kVK_ANSI_A), "b": UInt32(kVK_ANSI_B), "c": UInt32(kVK_ANSI_C),
    "d": UInt32(kVK_ANSI_D), "e": UInt32(kVK_ANSI_E), "f": UInt32(kVK_ANSI_F),
    "g": UInt32(kVK_ANSI_G), "h": UInt32(kVK_ANSI_H), "i": UInt32(kVK_ANSI_I),
    "j": UInt32(kVK_ANSI_J), "k": UInt32(kVK_ANSI_K), "l": UInt32(kVK_ANSI_L),
    "m": UInt32(kVK_ANSI_M), "n": UInt32(kVK_ANSI_N), "o": UInt32(kVK_ANSI_O),
    "p": UInt32(kVK_ANSI_P), "q": UInt32(kVK_ANSI_Q), "r": UInt32(kVK_ANSI_R),
    "s": UInt32(kVK_ANSI_S), "t": UInt32(kVK_ANSI_T), "u": UInt32(kVK_ANSI_U),
    "v": UInt32(kVK_ANSI_V), "w": UInt32(kVK_ANSI_W), "x": UInt32(kVK_ANSI_X),
    "y": UInt32(kVK_ANSI_Y), "z": UInt32(kVK_ANSI_Z),
    "0": UInt32(kVK_ANSI_0), "1": UInt32(kVK_ANSI_1), "2": UInt32(kVK_ANSI_2),
    "3": UInt32(kVK_ANSI_3), "4": UInt32(kVK_ANSI_4), "5": UInt32(kVK_ANSI_5),
    "6": UInt32(kVK_ANSI_6), "7": UInt32(kVK_ANSI_7), "8": UInt32(kVK_ANSI_8),
    "9": UInt32(kVK_ANSI_9),
    "space": UInt32(kVK_Space),
    "grave": UInt32(kVK_ANSI_Grave), "`": UInt32(kVK_ANSI_Grave),
    "tab": UInt32(kVK_Tab),
    "f1": UInt32(kVK_F1), "f2": UInt32(kVK_F2), "f3": UInt32(kVK_F3),
    "f4": UInt32(kVK_F4), "f5": UInt32(kVK_F5), "f6": UInt32(kVK_F6),
    "f7": UInt32(kVK_F7), "f8": UInt32(kVK_F8), "f9": UInt32(kVK_F9),
    "f10": UInt32(kVK_F10), "f11": UInt32(kVK_F11), "f12": UInt32(kVK_F12),
]

func parseConfig() -> HotkeyConfig {
    var spec = "ctrl+opt+h"
    var toggle = true
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        switch args[i] {
        case "--key":
            if i + 1 < args.count { spec = args[i + 1]; i += 1 }
        case "--no-toggle":
            toggle = false
        case "--toggle":
            toggle = true
        default:
            break
        }
        i += 1
    }

    let parts = spec.lowercased().split(whereSeparator: { $0 == "+" || $0 == "-" }).map(String.init)
    var mods: UInt32 = 0
    var code: UInt32? = nil
    for p in parts {
        switch p {
        case "cmd", "command", "super": mods |= UInt32(cmdKey)
        case "ctrl", "control": mods |= UInt32(controlKey)
        case "opt", "option", "alt": mods |= UInt32(optionKey)
        case "shift": mods |= UInt32(shiftKey)
        default:
            if let k = keyMap[p] { code = k }
        }
    }
    guard let finalCode = code, mods != 0 else {
        fputs("Invalid hotkey spec: \(spec)\n", stderr)
        exit(2)
    }
    return HotkeyConfig(label: spec, keyCode: finalCode, modifiers: mods, toggle: toggle)
}

var gConfig = parseConfig()
var gHotKeyRef: EventHotKeyRef?

func launchOrRaiseHerdr() {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    if FileManager.default.fileExists(atPath: targetAppPath) {
        task.arguments = ["-a", targetAppPath]
    } else {
        task.arguments = ["-b", targetBundleID]
    }
    try? task.run()
}

func triggerHerdr() {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: targetBundleID)
    if let herdr = running.first {
        if gConfig.toggle && herdr.isActive && !herdr.isHidden {
            herdr.hide()
            return
        }
        herdr.unhide()
        herdr.activate(options: .activateAllWindows)
        // Also run `open -a` so minimized or closed windows reopen cleanly.
        launchOrRaiseHerdr()
    } else {
        launchOrRaiseHerdr()
    }
}

let hotKeyHandler: EventHandlerUPP = { _, event, _ in
    var hkID = EventHotKeyID()
    let status = GetEventParameter(
        event,
        EventParamName(kEventParamDirectObject),
        EventParamType(typeEventHotKeyID),
        nil,
        MemoryLayout<EventHotKeyID>.size,
        nil,
        &hkID
    )
    if status == noErr && hkID.id == 1 {
        DispatchQueue.main.async {
            triggerHerdr()
        }
    }
    return noErr
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

var eventType = EventTypeSpec(
    eventClass: OSType(kEventClassKeyboard),
    eventKind: UInt32(kEventHotKeyPressed)
)
let installStatus = InstallEventHandler(
    GetApplicationEventTarget(),
    hotKeyHandler,
    1,
    &eventType,
    nil,
    nil
)
guard installStatus == noErr else {
    fputs("InstallEventHandler failed: \(installStatus)\n", stderr)
    exit(1)
}

let hkID = EventHotKeyID(signature: OSType(0x48524452), id: 1) // 'HRDR'
let regStatus = RegisterEventHotKey(
    gConfig.keyCode,
    gConfig.modifiers,
    hkID,
    GetApplicationEventTarget(),
    0,
    &gHotKeyRef
)
guard regStatus == noErr else {
    fputs("RegisterEventHotKey failed for \(gConfig.label): \(regStatus)\n", stderr)
    exit(1)
}

fputs("herdr-hotkey active: key=\(gConfig.label) toggle=\(gConfig.toggle) pid=\(ProcessInfo.processInfo.processIdentifier)\n", stdout)
fflush(stdout)

app.run()
