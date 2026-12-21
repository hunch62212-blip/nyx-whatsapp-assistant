// nyx-voice: always-on voice front end for Nyx on this Mac.
//   * "Hey Nyx ..." wake phrase (on-device speech recognition), or HOLD the fn key to talk (push to talk).
//   * Only answers boss's voice: every wake and command is checked against his voiceprint (nyx-speaker, :8791).
//   * Instant on-screen HUD (listening / live transcript / thinking / reply), then the reply is spoken.
//   * `touch ~/.nyx/enroll-request` starts the guided voice enrollment shown on the HUD.
// Config comes from the environment (launchd plist, from ~/.nyx/voice.env):
//   NYX_VOICE_URL, NYX_VOICE_TOKEN, optional NYX_SAY_VOICE, NYX_VERIFY=off, NYX_VOICE_DEBUG=0
import Foundation
import Speech
import AVFoundation
import AppKit
import CoreGraphics

let env = ProcessInfo.processInfo.environment
let nyxDir = NSHomeDirectory() + "/.nyx"
let voiceURL = URL(string: env["NYX_VOICE_URL"] ?? "")
let voiceToken = env["NYX_VOICE_TOKEN"] ?? ""
let sayVoice = env["NYX_SAY_VOICE"] ?? ""
let verifyOn = (env["NYX_VERIFY"] ?? "on") != "off"
let debug = (env["NYX_VOICE_DEBUG"] ?? "1") != "0"
let speakerURL = URL(string: "http://127.0.0.1:8791")!
let SR = 16000

func log(_ s: String) { FileHandle.standardError.write(("[nyx-voice] " + s + "\n").data(using: .utf8)!) }
guard voiceURL != nil, !voiceToken.isEmpty else { log("NYX_VOICE_URL / NYX_VOICE_TOKEN not set"); exit(1) }

// "hey nyx" as the recogniser tends to hear it
let wake = try! NSRegularExpression(
    pattern: "\\b(?:(?:hey|hay|hi|ok|okay)[ ,.]+(?:nyx|nix|nicks|nics|knicks|necks|nick's|nex|nyxe|nyks|niks|next|nick|nikes|nexus|nyx's)|nyx)\\b",
    options: [.caseInsensitive])

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

// MARK: - HUD (instant feedback)
final class HUD {
    let panel: NSPanel
    let label = NSTextField(wrappingLabelWithString: "")
    var hideWork: DispatchWorkItem?

    init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 300, height: 52), styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let fx = NSVisualEffectView(frame: panel.contentRect(forFrameRect: panel.frame))
        fx.material = .hudWindow
        fx.state = .active
        fx.wantsLayer = true
        fx.layer?.cornerRadius = 18
        fx.layer?.masksToBounds = true
        fx.autoresizingMask = [.width, .height]
        label.textColor = .white
        label.font = .systemFont(ofSize: 15, weight: .medium)
        label.alignment = .center
        label.maximumNumberOfLines = 8
        label.drawsBackground = false
        fx.addSubview(label)
        panel.contentView = fx
    }

    func show(_ text: String, hideAfter: TimeInterval? = nil) {
        DispatchQueue.main.async {
            self.hideWork?.cancel()
            let font = self.label.font!
            let maxW: CGFloat = 520
            let box = (text as NSString).boundingRect(with: NSSize(width: maxW, height: 400), options: [.usesLineFragmentOrigin],
                                                      attributes: [.font: font])
            let w = min(maxW + 40, max(220, ceil(box.width) + 44))
            let h = ceil(box.height) + 28
            self.label.stringValue = text
            self.label.frame = NSRect(x: 20, y: 14, width: w - 40, height: h - 28)
            let screen = NSScreen.main ?? NSScreen.screens[0]
            let vf = screen.visibleFrame
            self.panel.setFrame(NSRect(x: vf.midX - w / 2, y: vf.maxY - h - 14, width: w, height: h), display: true)
            self.panel.orderFrontRegardless()
            if let t = hideAfter {
                let work = DispatchWorkItem { self.panel.orderOut(nil) }
                self.hideWork = work
                DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: work)
            }
        }
    }

    func hide() { DispatchQueue.main.async { self.hideWork?.cancel(); self.panel.orderOut(nil) } }
}
let hud = HUD()

// MARK: - 16 kHz mono ring buffer (for voice verification and enrollment)
final class Ring {
    private var data = [Float]()
    private var base = 0
    private let cap = SR * 14
    private let lock = NSLock()
    var total: Int { lock.lock(); defer { lock.unlock() }; return base + data.count }
    func append(_ p: UnsafeBufferPointer<Float>) {
        lock.lock(); defer { lock.unlock() }
        data.append(contentsOf: p)
        if data.count > cap { let drop = data.count - cap; data.removeFirst(drop); base += drop }
    }
    func slice(from: Int) -> [Float] {
        lock.lock(); defer { lock.unlock() }
        let start = max(0, from - base)
        return start < data.count ? Array(data[start...]) : []
    }
}
let ring = Ring()

func wavData(_ s: [Float]) -> Data {
    var d = Data()
    let n = s.count
    func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
    func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
    d.append("RIFF".data(using: .ascii)!); u32(UInt32(36 + n * 2)); d.append("WAVEfmt ".data(using: .ascii)!)
    u32(16); u16(1); u16(1); u32(UInt32(SR)); u32(UInt32(SR * 2)); u16(2); u16(16)
    d.append("data".data(using: .ascii)!); u32(UInt32(n * 2))
    var pcm = [Int16](repeating: 0, count: n)
    for i in 0..<n { pcm[i] = Int16(max(-1, min(1, s[i])) * 32767) }
    pcm.withUnsafeBytes { d.append(contentsOf: $0) }
    return d
}

// MARK: - speaker verification
struct Verdict { var ok: Bool; var score: Double?; var threshold: Double?; var enrolled: Bool; var down: Bool }

func httpJSON(_ url: URL, body: Data, timeout: TimeInterval) -> [String: Any]? {
    var req = URLRequest(url: url, timeoutInterval: timeout)
    req.httpMethod = "POST"
    req.httpBody = body
    var out: [String: Any]?
    let sem = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: req) { data, _, _ in
        if let data = data { out = try? JSONSerialization.jsonObject(with: data) as? [String: Any] }
        sem.signal()
    }.resume()
    sem.wait()
    return out
}

func fmt(_ v: Double?) -> String { v.map { String(format: "%.2f", $0) } ?? "n/a" }

func verify(_ samples: [Float]) -> Verdict {
    guard verifyOn else { return Verdict(ok: true, score: nil, threshold: nil, enrolled: false, down: false) }
    let enrolledOnDisk = FileManager.default.fileExists(atPath: nyxDir + "/voiceprint.json")
    guard let j = httpJSON(speakerURL.appendingPathComponent("verify"), body: wavData(samples), timeout: 6), j["ok"] != nil else {
        log("speaker service not answering")
        return Verdict(ok: !enrolledOnDisk, score: nil, threshold: nil, enrolled: enrolledOnDisk, down: true)  // enrolled but service down: fail closed
    }
    return Verdict(ok: (j["ok"] as? Bool) ?? false, score: j["score"] as? Double, threshold: j["threshold"] as? Double,
                   enrolled: (j["enrolled"] as? Bool) ?? false, down: false)
}

// MARK: - listener
final class Listener {
    var engine = AVAudioEngine()
    let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))!
    let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(SR), channels: 1, interleaved: false)!
    var converter: AVAudioConverter?
    private let reqLock = NSLock()
    private var _request: SFSpeechAudioBufferRecognitionRequest?
    var request: SFSpeechAudioBufferRecognitionRequest? {
        get { reqLock.lock(); defer { reqLock.unlock() }; return _request }
        set { reqLock.lock(); _request = newValue; reqLock.unlock() }
    }
    var task: SFSpeechRecognitionTask?
    var gen = 0

    var busy = false              // verifying / asking / speaking: ignore the microphone
    var enrolling = false
    var armed = false             // wake phrase accepted (or fn held): collecting the command
    var direct = false            // fn held: the whole transcript is the command
    var wakeChecking = false
    var wakeFloor = 0             // ignore wake phrases before this transcript offset (rejected voices)
    var command = ""
    var lastChange = Date()
    var startedAt = Date()
    var lastText = ""
    var clipStart = 0             // ring position where this utterance begins

    // fn push to talk
    var ptt = false, pttReleasing = false
    var fnDownAt = Date.distantPast
    var fnHeld = false
    var fnTapOK = false, lastTapTry = Date.distantPast

    // mic health
    var peak: Float = 0, sessionPeak: Float = 0, zeroLevels = 0, deadRetries = 0
    var lastLevelLog = Date(), lastRestart = Date.distantPast
    var timer: Timer?

    // MARK: audio engine
    func start() {
        lastRestart = Date()
        stopEngine()
        engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        converter = AVAudioConverter(from: format, to: target)
        sessionPeak = 0
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buf, _ in
            guard let self = self else { return }
            self.request?.append(buf)
            if let conv = self.converter {
                let cap = AVAudioFrameCount(Double(buf.frameLength) * Double(SR) / format.sampleRate) + 32
                if let out = AVAudioPCMBuffer(pcmFormat: self.target, frameCapacity: cap) {
                    var fed = false
                    var err: NSError?
                    conv.convert(to: out, error: &err) { _, status in
                        if fed { status.pointee = .noDataNow; return nil }
                        fed = true; status.pointee = .haveData; return buf
                    }
                    if let ch = out.floatChannelData?[0], out.frameLength > 0 {
                        ring.append(UnsafeBufferPointer(start: ch, count: Int(out.frameLength)))
                        var sum: Float = 0
                        for i in 0..<Int(out.frameLength) { sum += ch[i] * ch[i] }
                        let rms = (sum / Float(out.frameLength)).squareRoot()
                        DispatchQueue.main.async { if rms > self.peak { self.peak = rms }; if rms > self.sessionPeak { self.sessionPeak = rms } }
                    }
                }
            }
        }
        newRecognition()
        engine.prepare()
        do { try engine.start() } catch {
            log("engine start failed: \(error.localizedDescription)")
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { if !self.busy { self.start() } }
        }
    }

    func stopEngine() {
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        gen += 1
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
    }

    /// Fresh speech-recognition session on the already running engine (no audio is lost, so this is instant).
    func newRecognition(direct d: Bool = false) {
        gen += 1
        let my = gen
        request?.endAudio()
        task?.cancel()
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.contextualStrings = ["Nyx", "hey Nyx", "Hey Nyx", "okay Nyx"]
        if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        direct = d; armed = d; command = ""; lastText = ""; wakeFloor = 0; wakeChecking = false
        startedAt = Date(); lastChange = Date()
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async { if let s = self, s.gen == my { s.handle(result, error) } }
        }
    }

    func resume(after delay: TimeInterval = 0.8) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self.busy = false; self.armed = false; self.start() }
    }

    // MARK: recognition results
    func handle(_ result: SFSpeechRecognitionResult?, _ error: Error?) {
        guard !busy, !enrolling else { return }
        if let r = result {
            let text = r.bestTranscription.formattedString
            if text != lastText { lastText = text; if debug { log("heard so far: \(text.suffix(120))") } }
            if direct {
                let t = text.trimmingCharacters(in: .whitespaces)
                if t != command { command = t; lastChange = Date(); if ptt { hud.show("“\(t)”") } }
            } else {
                let ns = text as NSString
                let floor = min(wakeFloor, ns.length)
                if armed && wake.matches(in: text, range: NSRange(location: floor, length: ns.length - floor)).isEmpty {
                    // recognizer restarted its transcript after the pause: everything now is the command
                    let t = text.trimmingCharacters(in: CharacterSet(charactersIn: " ,.!?"))
                    if t != command { command = t; lastChange = Date(); if !t.isEmpty { hud.show("“\(t)”") } }
                } else if let m = wake.matches(in: text, range: NSRange(location: floor, length: ns.length - floor)).last {
                    let after = ns.substring(from: m.range.location + m.range.length).trimmingCharacters(in: CharacterSet(charactersIn: " ,.!?"))
                    if armed {
                        if after != command { command = after; lastChange = Date(); if !after.isEmpty { hud.show("“\(after)”") } }
                    } else if !wakeChecking {
                        beginWakeCheck()
                    }
                }
            }
        }
        if error != nil || (result?.isFinal ?? false) {
            if ptt { if pttReleasing { pttFire() } }
            else if armed && !command.isEmpty { fire() }
            else { newRecognition() }
        }
    }

    /// Is the person who said "hey Nyx" actually boss? Checked on the last couple of seconds of audio.
    func beginWakeCheck() {
        wakeChecking = true
        hud.show("Listening…")
        let from = max(0, ring.total - Int(2.4 * Double(SR)))
        let clip = ring.slice(from: from)
        let my = gen
        DispatchQueue.global().async {
            let v = verify(clip)
            DispatchQueue.main.async {
                self.wakeChecking = false
                guard self.gen == my else { return }
                // the wake check is lenient (short clip); the full utterance is checked strictly before anything is sent
                let pass = v.ok || (v.score != nil && v.threshold != nil && v.score! >= v.threshold! - 0.24)
                if pass {
                    self.armed = true; self.clipStart = from; self.command = ""; self.lastChange = Date()
                    log("wake (score \(fmt(v.score)))")
                    hud.show("Listening…")
                } else {
                    log("wake ignored: not boss (score \(fmt(v.score)))")
                    hud.hide()
                    self.wakeFloor = (self.lastText as NSString).length
                }
            }
        }
    }

    // MARK: timers
    func tick() {
        guard !busy, !enrolling else { return }
        if !fnTapOK && Date().timeIntervalSince(lastTapTry) > 5 { setupFnKey() }
        if FileManager.default.fileExists(atPath: nyxDir + "/enroll-request") { startEnroll(); return }
        if Date().timeIntervalSince(lastLevelLog) > 10 {
            if debug { log("mic level peak \(String(format: "%.4f", peak)) running=\(engine.isRunning)") }
            zeroLevels = peak == 0 ? zeroLevels + 1 : 0; peak = 0; lastLevelLog = Date()
            if zeroLevels >= 2 { zeroLevels = 0; log("mic looks dead, restarting audio"); start(); return }
        }
        if sessionPeak > 0 { deadRetries = 0 }
        else if Date().timeIntervalSince(startedAt) > 2.5 && Date().timeIntervalSince(lastRestart) > 2.5 && deadRetries < 4 {
            deadRetries += 1; log("no audio from the mic yet, restarting input (\(deadRetries))"); start(); return
        }
        restartIfStopped("engine stopped")
        if ptt { if Date().timeIntervalSince(fnDownAt) > 60 { fnUp(force: true) }; return }
        if armed {
            let quiet = Date().timeIntervalSince(lastChange)
            if !command.isEmpty && quiet > 0.8 { fire() }
            else if command.isEmpty && quiet > 10 { log("nothing after wake phrase"); hud.hide(); newRecognition() }
        } else if Date().timeIntervalSince(startedAt) > 50 {
            newRecognition() // recognition sessions are time limited: roll over while idle
        }
    }

    func restartIfStopped(_ why: String) {
        guard !busy, !enrolling, Date().timeIntervalSince(lastRestart) > 1.2 else { return }
        if why == "config change" || !engine.isRunning { log("audio \(why): restarting input"); start() }
    }

    // MARK: sending a command
    func fire() {
        let said = command
        let from = clipStart
        busy = true; armed = false; ptt = false; pttReleasing = false
        hud.show("Thinking…")
        let clip = ring.slice(from: max(from, ring.total - SR * 10))
        stopEngine()
        DispatchQueue.global().async {
            let v = verify(clip)
            if !v.ok {
                log("rejected: not boss (score \(fmt(v.score)), need \(fmt(v.threshold))\(v.down ? ", speaker service down" : ""))")
                hud.show(v.down ? "Voice check unavailable" : "That doesn't sound like you", hideAfter: 2.0)
                self.resume(); return
            }
            log("heard: \(said) (score \(fmt(v.score)))")
            let reply = self.quick(said) ?? self.ask(said)
            if let reply = reply, !reply.isEmpty {
                hud.show(String(reply.prefix(400)), hideAfter: min(14, 3 + Double(reply.count) / 14))
                self.speak(reply)
            } else {
                hud.show("Couldn't reach the server", hideAfter: 3)
                self.speak("Sorry, I couldn't reach the server.")
            }
            self.resume()
        }
    }

    /// Instant path for plain "open <app>": no model round trip. Returns nil to fall through to the bot.
    func quick(_ said: String) -> String? {
        let t = said.trimmingCharacters(in: CharacterSet(charactersIn: " ,.!?")).lowercased()
        guard let m = try? NSRegularExpression(pattern: "^(?:please )?(?:open|launch|start)(?: up)? (?:the )?([a-z0-9 .+&'-]{2,40})(?: app| application)?$"),
              let r = m.firstMatch(in: t, range: NSRange(location: 0, length: (t as NSString).length)) else { return nil }
        let app = (t as NSString).substring(with: r.range(at: 1)).split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        guard let envText = try? String(contentsOfFile: nyxDir + "/mac.env"),
              let line = envText.split(separator: "\n").first(where: { $0.hasPrefix("NYX_MAC_TOKEN=") }) else { return nil }
        let token = String(line.dropFirst("NYX_MAC_TOKEN=".count))
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8790/action/open")!, timeoutInterval: 6)
        req.httpMethod = "POST"; req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["app": app])
        var ok = false
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { _, resp, _ in ok = (resp as? HTTPURLResponse)?.statusCode == 200; sem.signal() }.resume()
        sem.wait()
        return ok ? "Opening \(app), sir." : nil
    }

    func ask(_ text: String) -> String? {
        var req = URLRequest(url: voiceURL!, timeoutInterval: 75)
        req.httpMethod = "POST"
        req.setValue("Bearer \(voiceToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text])
        var out: String?
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { data, _, err in
            if let data = data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { out = j["reply"] as? String }
            else { log("request failed: \(err?.localizedDescription ?? "bad response")") }
            sem.signal()
        }.resume()
        sem.wait()
        return out
    }

    func speak(_ text: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: nyxDir + "/mac/speak.sh")
        p.arguments = [sayVoice, String(text.prefix(1200))]
        try? p.run(); p.waitUntilExit()
    }

    // MARK: fn key (hold to talk)
    func setupFnKey() {
        lastTapTry = Date()
        let mask: CGEventMask = (CGEventMask(1) << CGEventMask(CGEventType.flagsChanged.rawValue)) | (CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue))
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask,
                                          callback: fnCallback, userInfo: nil) else {
            log("fn key: Input Monitoring permission missing (System Settings > Privacy & Security > Input Monitoring > enable nyx-voice)")
            _ = CGRequestListenEventAccess()
            return
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        fnTapOK = true
        log("fn key push-to-talk ready")
    }

    func fnChanged(down: Bool) {
        log("fn \(down ? "down" : "up") (busy=\(busy) enrolling=\(enrolling) ptt=\(ptt))")
        if down && !fnHeld { fnHeld = true; fnDown() }
        else if !down && fnHeld { fnHeld = false; fnUp(force: false) }
    }

    func fnDown() {
        guard !busy, !enrolling, !ptt else { return }
        ptt = true; pttReleasing = false; fnDownAt = Date()
        clipStart = max(0, ring.total - SR / 4)
        hud.show("Listening…")
        newRecognition(direct: true)
    }

    func fnUp(force: Bool) {
        guard ptt, !pttReleasing else { return }
        if !force && Date().timeIntervalSince(fnDownAt) < 0.3 { ptt = false; hud.hide(); newRecognition(); return } // accidental tap
        pttReleasing = true
        request?.endAudio() // lets the recogniser finalise immediately
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { if self.ptt && self.pttReleasing { self.pttFire() } }
    }

    func pttFire() {
        guard ptt else { return }
        ptt = false; pttReleasing = false
        if command.isEmpty { hud.show("Didn't catch that", hideAfter: 1.5); newRecognition(); return }
        fire()
    }

    func otherKey() {  // fn+arrow, fn+F-key etc: not a push to talk
        if ptt && !pttReleasing && Date().timeIntervalSince(fnDownAt) < 0.35 { ptt = false; hud.hide(); newRecognition() }
    }

    // MARK: voice enrollment (guided on the HUD)
    let enrollPrompts: [(String, Double)] =
        Array(repeating: ("Hey Nyx", 2.4), count: 8) + [
            ("Open Chrome", 2.8), ("What's on my screen right now?", 3.6), ("Hey Nyx, what time is it?", 3.6),
            ("Scroll down a little", 2.8), ("Send a message to Ahrav", 3.2), ("Turn the volume up", 2.8),
            ("Hey Nyx, open YouTube", 3.4), ("Close this window", 2.8)]

    func startEnroll() {
        try? FileManager.default.removeItem(atPath: nyxDir + "/enroll-request")
        enrolling = true; armed = false; ptt = false
        let dir = nyxDir + "/voiceprint-samples"
        try? FileManager.default.removeItem(atPath: dir)
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        hud.show("Voice setup: I'll show 16 short phrases. Say each one in your normal voice, right after the red dot appears.")
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.5) { self.enrollStep(0, retried: false) }
    }

    func enrollStep(_ i: Int, retried: Bool) {
        if i >= enrollPrompts.count { finishEnroll(); return }
        let (phrase, secs) = enrollPrompts[i]
        let head = "\(i + 1)/\(enrollPrompts.count)   Say: “\(phrase)”"
        hud.show(head)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            hud.show(head + "   🔴")
            let from = ring.total
            DispatchQueue.main.asyncAfter(deadline: .now() + secs) {
                let clip = ring.slice(from: from)
                let level = clip.map { abs($0) }.max() ?? 0
                if level < 0.02 {
                    if retried { hud.show("Can't hear you. Check the microphone, then run nyx-enroll again.", hideAfter: 5); self.enrolling = false; return }
                    hud.show("Too quiet, again please…")
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.enrollStep(i, retried: true) }
                    return
                }
                try? wavData(clip).write(to: URL(fileURLWithPath: String(format: "%@/%02d.wav", nyxDir + "/voiceprint-samples", i)))
                self.enrollStep(i + 1, retried: false)
            }
        }
    }

    func finishEnroll() {
        hud.show("Learning your voice…")
        DispatchQueue.global().async {
            let body = try! JSONSerialization.data(withJSONObject: ["dir": nyxDir + "/voiceprint-samples"])
            let j = httpJSON(speakerURL.appendingPathComponent("enroll"), body: body, timeout: 60)
            DispatchQueue.main.async {
                if let j = j, let n = j["samples"] as? Int {
                    log("enrolled \(n) samples, threshold \(fmt(j["threshold"] as? Double)), loo_min \(fmt(j["loo_min"] as? Double))")
                    hud.show("Done. I'll only answer you now. (\(n) samples)", hideAfter: 4)
                } else {
                    log("enroll failed: \(String(describing: j))")
                    hud.show("Voice setup failed: \((j?["error"] as? String) ?? "speaker service not answering")", hideAfter: 6)
                }
                // clean up the raw recordings, keep only the voiceprint
                try? FileManager.default.removeItem(atPath: nyxDir + "/voiceprint-samples")
                self.enrolling = false; self.start()
            }
        }
    }
}

let listener = Listener()

let debugKeys = true
func fnCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    switch type {
    case .flagsChanged:
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        let flags = event.flags
        if debugKeys { log("flagsChanged keycode \(code)") }
        if code == 61 { // right Option: backup hold-to-talk key
            let d = flags.contains(.maskAlternate)
            DispatchQueue.main.async { listener.fnChanged(down: d) }
        } else if code == 63 || code == 179 {
            let d = flags.contains(.maskSecondaryFn)
            DispatchQueue.main.async { listener.fnChanged(down: d) }
        }
    case .keyDown:
        DispatchQueue.main.async { listener.otherKey() }
    default:
        break
    }
    return Unmanaged.passUnretained(event)
}

NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { _ in listener.restartIfStopped("config change") }

SFSpeechRecognizer.requestAuthorization { status in
    log("speech auth status \(status.rawValue), mic status \(AVCaptureDevice.authorizationStatus(for: .audio).rawValue)")
    guard status == .authorized else { log("speech recognition not allowed: enable it in System Settings > Privacy & Security > Speech Recognition"); exit(2) }
    AVCaptureDevice.requestAccess(for: .audio) { ok in
        guard ok else { log("microphone not allowed: enable it in System Settings > Privacy & Security > Microphone"); exit(2) }
        DispatchQueue.main.async {
            log("listening for 'hey Nyx' (or hold fn)")
            listener.start()
            listener.setupFnKey()
            listener.timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { _ in listener.tick() }
        }
    }
}
app.run()
