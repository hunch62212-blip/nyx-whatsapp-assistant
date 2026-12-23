// NyxDesk: the Light bar goes on when HE sits down at this Mac and off when he leaves; other faces are ignored. Nothing else is controlled.
// It asks Nyx (POST /desk) to do the switching. Pictures are checked in memory and never saved or sent.
// The camera is only used while the Mac is plugged in and on the home Wi-Fi (HOME_ROUTER = the router's hardware address).
//   NyxDesk --where           shows whether it is plugged in and which Wi-Fi router it is on
//   NyxDesk --selftest        checks the sit/leave rules
//   NyxDesk --check a.jpg b.jpg   shows the faces in pictures and how well they match
import AppKit
import AVFoundation
import IOKit.ps
import SystemConfiguration
import CoreML
import Vision

enum Event { case sat, left }

/// Sitting needs his own close face in a few looks in a row. Leaving needs a few looks without him.
/// It can only "leave" after it "sat". When it cannot tell who is there, it trusts the last time it was sure, for a while.
struct Desk {
    static let SIT = 0.42, SIT_LOOKS = 3, MISSES = 3, AWAY = 12.0
    private(set) var seated = false, looks = 0, misses = 0
    private(set) var lastSure = 0.0
    private var lastHere = 0.0

    /// Typing counts as him, so the camera can stay closed, but only for a minute after his face was seen.
    func typing(idle: Double, now: Double) -> Bool { seated && idle < 3 && now - lastSure < 60 }

    mutating func see(_ s: Sight, idle: Double, now: Double) -> Event? {
        if !seated {
            looks = s.score >= Desk.SIT && s.mine >= 0.16 ? looks + 1 : 0
            guard looks >= Desk.SIT_LOOKS else { return nil }
            seated = true; looks = 0; misses = 0; lastSure = now; lastHere = now
            return .sat
        }
        let unsure = now - lastSure
        if s.score >= Faces.KEEP && s.mine >= 0.08 { lastSure = now; here(now) }
        else if s.stranger >= 0.16 { misses += 1 }
        else if s.turned >= 0.09 && unsure < 600 { here(now) }                  // looking at another screen
        else if (s.body >= 0.35 || idle < 3) && unsure < 180 { here(now) }      // looking down
        else { misses += 1 }
        return misses >= Desk.MISSES && now - lastHere >= Desk.AWAY ? leave() : nil
    }
    mutating func here(_ now: Double) { lastHere = now; misses = 0 }
    mutating func leave() -> Event? {
        looks = 0; misses = 0
        defer { seated = false }
        return seated ? .left : nil
    }
}
func words(_ s: Sight) -> String {
    s.score >= Faces.KEEP && s.mine >= 0.08 ? "him" : s.stranger >= 0.16 ? "someone else" : s.turned >= 0.09 ? "a turned face" : s.body >= 0.35 ? "a body, no face" : "nobody"
}

enum Place { case ready, unplugged, notHome }
func place(plugged: Bool, router: String?, home: String) -> Place {
    guard !home.isEmpty, router?.lowercased() == home.lowercased() else { return .notHome }
    return plugged ? .ready : .unplugged
}
func pluggedIn() -> Bool {
    let info = IOPSCopyPowerSourcesInfo().takeRetainedValue()
    return IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String? == kIOPMACPowerKey
}
/// Hardware address of the Wi-Fi's router. Unlike the Wi-Fi name, macOS gives this without location permission.
func wifiRouter() -> String? {
    let store = SCDynamicStoreCreate(nil, "NyxDesk" as CFString, nil, nil)
    let all = SCDynamicStoreCopyMultiple(store, nil, ["State:/Network/Service/[^/]+/IPv4"] as CFArray) as? [String: [String: Any]] ?? [:]
    return all.values.first { $0["InterfaceName"] as? String == "en0" }?["ARPResolvedHardwareAddress"] as? String
}

func log(_ s: String) { print("\(ISO8601DateFormatter().string(from: Date())) \(s)"); fflush(stdout) }

let faces = Faces()

final class Camera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession(), queue = DispatchQueue(label: "nyx.desk.camera")
    private var ready = false, checked = 0.0
    private let lock = NSLock()
    private var latest: (Sight, Double)?
    private let ci = CIContext()
    var lesson: (([Faces.Face]) -> Void)? // set while learning his face

    func start() { queue.async { [self] in
        if !ready {
            guard let cam = AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera], mediaType: .video, position: .unspecified).devices.first,
                  let input = try? AVCaptureDeviceInput(device: cam), session.canAddInput(input) else { return log("no camera") }
            let out = AVCaptureVideoDataOutput()
            out.alwaysDiscardsLateVideoFrames = true
            out.setSampleBufferDelegate(self, queue: queue)
            session.beginConfiguration()
            session.sessionPreset = .vga640x480
            session.addInput(input)
            if session.canAddOutput(out) { session.addOutput(out) }
            session.commitConfiguration()
            ready = true
        }
        checked = ProcessInfo.processInfo.systemUptime + 0.1 // skip the first dark frames
        if !session.isRunning { session.startRunning() }
    } }
    func stop() { queue.async { [self] in if session.isRunning { session.stopRunning() } }; lock.lock(); latest = nil; lock.unlock() }
    /// The newest result, once, if it is fresh.
    func take(_ now: Double) -> Sight? {
        lock.lock(); defer { latest = nil; lock.unlock() }
        return latest.flatMap { now - $0.1 < 5 ? $0.0 : nil }
    }
    func captureOutput(_ o: AVCaptureOutput, didOutput b: CMSampleBuffer, from c: AVCaptureConnection) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - checked >= 0.6, let px = CMSampleBufferGetImageBuffer(b) else { return }
        checked = now
        let frame = CIImage(cvPixelBuffer: px)
        guard let image = ci.createCGImage(frame, from: frame.extent) else { return }
        if let lesson { let f = faces.look(image).faces; return DispatchQueue.main.async { lesson(f) } }
        let s = faces.sight(image)
        lock.lock(); latest = (s, now); lock.unlock()
    }
}

final class App: NSObject, NSApplicationDelegate {
    private let camera = Camera()
    private var desk = Desk(), paused = false, allowed = false, turn = 0
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let status = NSMenuItem(title: "Starting", action: nil, keyEquivalent: "")
    private lazy var learn = NSMenuItem(title: "Learn my face…", action: #selector(startLesson), keyEquivalent: "")
    private var lesson: Lesson?, lastSeen = ""
    private lazy var pause = NSMenuItem(title: "Pause", action: #selector(togglePause), keyEquivalent: "")

    func applicationDidFinishLaunching(_ n: Notification) {
        let menu = NSMenu()
        pause.target = self; learn.target = self
        menu.addItem(status); menu.addItem(learn); menu.addItem(pause)
        item.menu = menu
        show("Waiting for camera permission")
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [self] _ in
            // Asleep, it could not notice him leaving, so the light goes off now.
            camera.stop(); opened = nil
            if desk.leave() == .left { send(false, wait: true) }
        }
        AVCaptureDevice.requestAccess(for: .video) { ok in DispatchQueue.main.async { [self] in
            log(ok ? "camera allowed" : "camera not allowed")
            guard ok else { return show("Camera is off: System Settings > Privacy & Security > Camera") }
            allowed = true
            Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [self] _ in tick() }
            show("Camera off: not on home Wi-Fi")
            if faces.known.isEmpty { startLesson() }
        } }
    }
    /// The camera only opens for a peek: every 8 s while he sits (less while he types), quicker when it just missed him,
    /// every 5 s or as soon as the Mac is touched while he is away, and not at all with the screen asleep.
    private var spot = Place.notHome, nextSpot = 0.0
    private var opened: Double?, nextLook = 0.0, lastLook = 0.0
    private func tick() {
        if paused || lesson != nil || faces.known.isEmpty { return }
        let now = ProcessInfo.processInfo.systemUptime
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        if now >= nextSpot { nextSpot = now + 5; moved(to: place(plugged: pluggedIn(), router: wifiRouter(), home: ProcessInfo.processInfo.environment["HOME_ROUTER"] ?? "")) }
        guard spot == .ready else { return }
        if let since = opened {
            guard let sight = camera.take(now) else {
                if now - since < 5 { return }
                camera.stop(); opened = nil; lastLook = now; nextLook = now + 5
                // No picture is not proof that he left, unless the Mac is untouched for minutes too.
                if idle > 300 { act(desk.leave()) }
                return
            }
            let seen = words(sight)
            if seen != lastSeen { lastSeen = seen; log("sees \(seen) (match \(String(format: "%.2f", sight.score)))") }
            act(desk.see(sight, idle: idle, now: now))
            if !desk.seated && desk.looks > 0 { opened = now; return } // his face: keep looking until sure
            camera.stop()
            opened = nil; lastLook = now; nextLook = now + (!desk.seated ? 5 : desk.misses > 0 ? 2.5 : 8)
        } else if desk.typing(idle: idle, now: now) {
            desk.here(now)
        } else if now >= nextLook || (!desk.seated && idle < 2 && now - lastLook > 3) {
            if !desk.seated && CGDisplayIsAsleep(CGMainDisplayID()) != 0 { return }
            opened = now
            camera.start()
        }
    }
    @objc private func startLesson() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Teach the desk light your face"
        a.informativeText = "Sit where you normally sit, alone in the picture. Click Start, look at the screen and slowly turn your head a little each way for about 10 seconds. No pictures are saved."
        a.addButton(withTitle: "Start"); a.addButton(withTitle: "Not now")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        camera.stop(); opened = nil
        lesson = Lesson()
        show("Learning your face: look at the screen")
        camera.lesson = { [self] f in
            guard lesson != nil else { return }
            lesson!.add(f)
            item.button?.title = " \(lesson!.samples.count)/\(Lesson.NEED)"
            if lesson!.done { finishLesson() }
        }
        camera.start()
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [self] in if lesson != nil { finishLesson() } }
    }
    private func finishLesson() {
        let got = lesson?.samples ?? [], skipped = lesson?.skipped ?? [:], ok = lesson?.done == true
        lesson = nil; camera.lesson = nil; camera.stop()
        item.button?.title = ""
        log("lesson: \(got.count) good looks, skipped \(skipped)")
        if ok { do { try faces.save(got) } catch { log("could not save the face: \(error)") } }
        log(ok ? "learned his face" : "could not learn the face, only \(got.count) good looks")
        _ = desk.leave(); spot = .notHome; nextSpot = 0; nextLook = 0
        show(ok ? "Learned your face" : "Couldn't see your face well enough")
        let a = NSAlert()
        a.messageText = ok ? "Got it" : "That didn't work"
        a.informativeText = ok ? "The light bar now only follows you." : "I couldn't see one clear face. Turn on a light, sit alone in front of the Mac, and choose Learn my face from the lightbulb menu."
        a.runModal()
    }
    /// Unplugged at the desk: the light stays as it is until the Mac sleeps or leaves home. Away from home counts as leaving.
    private func moved(to new: Place) {
        guard new != spot else { return }
        spot = new
        log("\(new)")
        if new != .ready { camera.stop(); opened = nil }
        if new == .notHome { act(desk.leave()) }
        show(new == .ready ? (desk.seated ? "At the desk" : "Nobody at the desk") : new == .unplugged ? "Camera off: not plugged in" : "Camera off: not on home Wi-Fi")
    }
    private func act(_ event: Event?) {
        guard let e = event else { return }
        log(e == .sat ? "sat down" : "left")
        show(e == .sat ? "At the desk" : "Nobody at the desk")
        send(e == .sat)
    }
    @objc private func togglePause() {
        paused.toggle()
        pause.title = paused ? "Resume" : "Pause"
        _ = desk.leave() // the light stays as it is; after resuming he counts as newly sat down
        camera.stop(); opened = nil; nextLook = 0
        spot = .notHome; nextSpot = 0 // looked up again on the next tick
        show(paused ? "Paused, camera off" : "Resuming")
    }
    private func show(_ s: String) {
        status.title = s
        item.button?.image = NSImage(systemSymbolName: paused || !allowed || spot != .ready ? "lightbulb.slash" : desk.seated ? "lightbulb.fill" : "lightbulb", accessibilityDescription: "Nyx desk light: \(s)")
    }
    /// Retries until it works or something newer happens.
    private func send(_ here: Bool, wait: Bool = false) {
        turn += 1
        post(here, turn: turn, done: wait ? DispatchSemaphore(value: 0) : nil)
    }
    private func post(_ here: Bool, turn mine: Int, done: DispatchSemaphore?) {
        guard mine == turn else { return }
        let file = NSHomeDirectory() + "/.claude/secrets/nyx-location.env"
        let line = (try? String(contentsOfFile: file, encoding: .utf8))?.split(separator: "\n").first { $0.hasPrefix("LOCATION_TOKEN=") }
        let token = line.map { $0.dropFirst(15).trimmingCharacters(in: CharacterSet(charactersIn: "\"' \r")) } ?? ""
        guard let base = ProcessInfo.processInfo.environment["NYX_BOT_URL"], let url = URL(string: base + "/desk") else { return log("NYX_BOT_URL is not set") }
        var r = URLRequest(url: url, timeoutInterval: done == nil ? 15 : 4)
        r.httpMethod = "POST"
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = Data("{\"here\":\(here)}".utf8)
        URLSession.shared.dataTask(with: r) { _, res, err in
            let code = (res as? HTTPURLResponse)?.statusCode ?? 0
            log("told Nyx here=\(here): \(code == 200 ? "ok" : err?.localizedDescription ?? "error \(code)")")
            if code != 200 { DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [self] in post(here, turn: mine, done: nil) } }
            done?.signal()
        }.resume()
        _ = done?.wait(timeout: .now() + 5)
    }
}

func selftest() {
    func check(_ ok: Bool, _ what: String) { print(ok ? "ok   " : "FAIL ", what); if !ok { failed = true } }
    var failed = false
    let me = Sight(score: 0.7, mine: 0.3, body: 0.8), other = Sight(score: 0.1, mine: 0.3, stranger: 0.3, body: 0.8), none = Sight()
    let turned = Sight(turned: 0.3, body: 0.8), down = Sight(body: 0.6), both = Sight(score: 0.7, mine: 0.2, stranger: 0.3)
    func sat() -> Desk { var d = Desk(); for i in 0..<3 { _ = d.see(me, idle: 99, now: Double(i)) }; return d }
    /// Looks every 3 s from second 5; returns when he counted as gone.
    func gone(_ s: Sight, idle: Double = 99) -> Double? { var d = sat(); return stride(from: 5.0, to: 2000, by: 3).first { d.see(s, idle: idle, now: $0) == .left } }
    var d = Desk()
    check((0..<3).map { d.see(me, idle: 99, now: Double($0)) } == [nil, nil, .sat], "sits after 3 looks at his face")
    check(d.see(me, idle: 99, now: 3) == nil, "sitting is reported once")
    d = Desk()
    check((0..<400).allSatisfy { d.see(other, idle: 0, now: Double($0)) == nil }, "someone else sitting down does nothing")
    d = Desk()
    check((0..<400).allSatisfy { d.see(Sight(score: 0.7, mine: 0.08), idle: 0, now: Double($0)) == nil }, "he does not count from across the room")
    d = Desk()
    check((0..<400).allSatisfy { d.see(none, idle: 99, now: Double($0)) == nil } && d.leave() == nil, "never acts before he sat")
    check(gone(none).map { $0 <= 20 } == true, "leaves within 20 s of an empty chair (\(gone(none) ?? -1))")
    check(gone(other, idle: 0).map { $0 <= 20 } == true, "leaves when someone else takes his place, even typing (\(gone(other, idle: 0) ?? -1))")
    check(gone(me) == nil && gone(both) == nil, "stays while he is there, also with company")
    check(gone(down).map { $0 > 180 && $0 < 200 } == true, "looking down is fine for 3 minutes (\(gone(down) ?? -1))")
    check(gone(turned).map { $0 > 600 && $0 < 620 } == true, "a turned head is fine for 10 minutes (\(gone(turned) ?? -1))")
    d = sat()
    check(d.typing(idle: 1, now: 30) && !d.typing(idle: 1, now: 70) && !d.typing(idle: 9, now: 30), "typing skips the camera for a minute at most")
    let a: [Float] = [1, 0], b: [Float] = [0, 1]
    func face(_ id: [Float], _ h: Double = 0.3) -> Faces.Face { Faces.Face(height: h, yaw: 0, id: id) }
    var l = Lesson()
    for _ in 0..<6 { l.add([face(a)]) }
    for _ in 0..<20 { l.add([face(b)]); l.add([face(a), face(b)]); l.add([face(a, 0.05)]); l.add([]) }
    check(l.samples == Array(repeating: a, count: 6) && !l.done, "a lesson ignores a second person")
    l = Lesson(); l.add([face(b)])
    for _ in 0..<20 { l.add([face(a)]) }
    check(l.done && !l.samples.contains(b), "a lesson recovers from a bad first look")
    d = sat()
    check(d.leave() == .left && d.leave() == nil, "sleep turns it off once")
    let home = "dc:08:aa:bb:cc:dd"
    check(place(plugged: true, router: "DC:08:AA:BB:CC:DD", home: home) == .ready, "runs plugged in at home")
    check(place(plugged: false, router: home, home: home) == .unplugged, "not on battery")
    check(place(plugged: true, router: "11:22:33:44:55:66", home: home) == .notHome && place(plugged: true, router: nil, home: home) == .notHome, "not on another Wi-Fi or none")
    check(place(plugged: true, router: "", home: "") == .notHome, "not when home is unknown")
    exit(failed ? 1 : 0)
}

let args = CommandLine.arguments
if args.contains("--selftest") { selftest() }
if args.contains("--where") { print(pluggedIn() ? "plugged-in" : "battery", wifiRouter() ?? "no-wifi"); exit(0) }
if let i = args.firstIndex(of: "--compile") { // turns the model package into the form the app loads
    let made = try MLModel.compileModel(at: URL(fileURLWithPath: args[i + 1])), to = URL(fileURLWithPath: Faces.dir + "/FaceID.mlmodelc")
    try? FileManager.default.removeItem(at: to)
    try FileManager.default.moveItem(at: made, to: to)
    exit(0)
}
if let i = args.firstIndex(of: "--check") {
    var all: [(String, [Float])] = []
    for p in args[(i + 1)...] {
        guard let img = NSImage(contentsOfFile: p)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { print("cannot read", p); continue }
        let r = faces.look(img), name = (p as NSString).lastPathComponent
        for (n, f) in r.faces.enumerated() {
            print(name, "face \(n + 1): height", String(format: "%.2f", f.height), "yaw", String(format: "%.2f", f.yaw), f.id == nil ? "no id" : "")
            if let id = f.id { all.append(("\(name)#\(n + 1)", id)) }
        }
        if r.faces.isEmpty { print(name, "no face") }
    }
    for a in all.indices { for b in all.indices where b > a { print(String(format: "%.2f", Faces.match(all[a].1, all[b].1)), all[a].0, all[b].0) } }
    exit(0)
}
let app = NSApplication.shared, delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
