// nyxctl: tiny input helper for the nyx-mac service. Needs Accessibility permission for clicks, typing and keys.
//   nyxctl size                      -> "<width> <height>" of the main display, in points
//   nyxctl click <x> <y> [left|right|double]
//   nyxctl type                      -> reads the text to type from stdin
//   nyxctl key <combo>               -> e.g. return, cmd+space, cmd+shift+t, arrow-down
import Foundation
import CoreGraphics
import ApplicationServices

func fail(_ m: String, _ code: Int32 = 1) -> Never {
    FileHandle.standardError.write((m + "\n").data(using: .utf8)!)
    exit(code)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else { fail("usage: nyxctl size|click|type|key") }

if cmd == "size" {
    let b = CGDisplayBounds(CGMainDisplayID())
    print("\(Int(b.width)) \(Int(b.height))")
    exit(0)
}

guard AXIsProcessTrusted() else {
    fail("Accessibility permission is missing for nyxctl. Enable it in System Settings > Privacy & Security > Accessibility.", 3)
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38,
    "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "delete": 51, "backspace": 51, "esc": 53, "escape": 53,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "arrow-left": 123, "arrow-right": 124, "arrow-down": 125, "arrow-up": 126,
]

func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton, clicks: Int64 = 1) {
    guard let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
    e.setIntegerValueField(.mouseEventClickState, value: clicks)
    e.post(tap: .cghidEventTap)
}

switch cmd {
case "click":
    guard args.count >= 3, let x = Double(args[1]), let y = Double(args[2]) else { fail("usage: nyxctl click x y [left|right|double]") }
    let kind = args.count > 3 ? args[3] : "left"
    let p = CGPoint(x: x, y: y)
    let b = CGDisplayBounds(CGMainDisplayID())
    guard p.x >= 0, p.y >= 0, p.x < b.width, p.y < b.height else { fail("click is outside the screen") }
    mouse(.mouseMoved, p, .left)
    usleep(60_000)
    if kind == "right" {
        mouse(.rightMouseDown, p, .right); usleep(40_000); mouse(.rightMouseUp, p, .right)
    } else {
        mouse(.leftMouseDown, p, .left, clicks: 1); usleep(40_000); mouse(.leftMouseUp, p, .left, clicks: 1)
        if kind == "double" {
            usleep(80_000)
            mouse(.leftMouseDown, p, .left, clicks: 2); usleep(40_000); mouse(.leftMouseUp, p, .left, clicks: 2)
        }
    }

case "move":
    guard args.count >= 3, let x = Double(args[1]), let y = Double(args[2]) else { fail("usage: nyxctl move x y") }
    mouse(.mouseMoved, CGPoint(x: x, y: y), .left)

case "scroll":  // scroll x y up|down|left|right lines
    guard args.count >= 5, let x = Double(args[1]), let y = Double(args[2]), let n = Int32(args[4]) else { fail("usage: nyxctl scroll x y dir lines") }
    mouse(.mouseMoved, CGPoint(x: x, y: y), .left)
    usleep(40_000)
    var v: Int32 = 0, h: Int32 = 0
    switch args[3] { case "up": v = n; case "down": v = -n; case "left": h = n; case "right": h = -n; default: fail("bad direction") }
    CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: v, wheel2: h, wheel3: 0)?.post(tap: .cghidEventTap)

case "drag":  // drag x1 y1 x2 y2
    guard args.count >= 5, let x1 = Double(args[1]), let y1 = Double(args[2]), let x2 = Double(args[3]), let y2 = Double(args[4]) else { fail("usage: nyxctl drag x1 y1 x2 y2") }
    let a = CGPoint(x: x1, y: y1), b = CGPoint(x: x2, y: y2)
    mouse(.mouseMoved, a, .left); usleep(60_000)
    mouse(.leftMouseDown, a, .left); usleep(80_000)
    for i in 1...14 {
        let t = Double(i) / 14
        mouse(.leftMouseDragged, CGPoint(x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t), .left); usleep(18_000)
    }
    usleep(60_000)
    mouse(.leftMouseUp, b, .left)

case "type":
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let text = String(data: data, encoding: .utf8), !text.isEmpty else { fail("no text on stdin") }
    for ch in text {
        if ch == "\n" || ch == "\r" {
            for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down)?.post(tap: .cghidEventTap) }
        } else {
            let units = Array(String(ch).utf16)
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
                e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                e?.post(tap: .cghidEventTap)
            }
        }
        usleep(9_000)
    }

case "key":
    guard args.count >= 2 else { fail("usage: nyxctl key combo") }
    var flags: CGEventFlags = []
    var code: CGKeyCode?
    for raw in args[1].lowercased().split(separator: "+").map(String.init) {
        switch raw {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option", "opt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default:
            guard let k = keyCodes[raw] else { fail("unknown key: \(raw)") }
            code = k
        }
    }
    guard let k = code else { fail("no key in combo") }
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: k, keyDown: down)
        e?.flags = flags
        e?.post(tap: .cghidEventTap)
    }

default:
    fail("unknown command: \(cmd)")
}
