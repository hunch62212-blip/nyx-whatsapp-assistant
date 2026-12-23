// Whose face is it? Runs on this Mac only. What it keeps about a face is a list of numbers, not a picture.
import AppKit
import CoreML
import Vision

/// What one look showed. Heights are parts of the picture's height.
struct Sight {
    var score = -1.0, mine = 0.0   // best match with his face, and that face's height
    var stranger = 0.0             // tallest face seen from the front that is not his
    var turned = 0.0               // tallest face turned too far away to judge
    var body = 0.0                 // tallest upper body
}

final class Faces {
    static let KEEP = 0.30
    static let dir = NSHomeDirectory() + "/.nyx-desk"
    private static let file = dir + "/face.json"
    private let net: MLModel?
    private(set) var known: [[Float]] = []

    init() {
        let c = MLModelConfiguration(); c.computeUnits = .cpuAndNeuralEngine
        net = try? MLModel(contentsOf: URL(fileURLWithPath: Faces.dir + "/FaceID.mlmodelc"), configuration: c)
        if let d = FileManager.default.contents(atPath: Faces.file) { known = (try? JSONDecoder().decode([[Float]].self, from: d)) ?? [] }
    }
    func save(_ samples: [[Float]]) throws {
        try JSONEncoder().encode(samples).write(to: URL(fileURLWithPath: Faces.file), options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: Faces.file)
        known = samples
    }
    static func match(_ a: [Float], _ b: [Float]) -> Double { Double(zip(a, b).reduce(0) { $0 + $1.0 * $1.1 }) }

    struct Face { var height: Double, yaw: Double, id: [Float]? }
    func look(_ image: CGImage) -> (faces: [Face], body: Double) {
        let marks = VNDetectFaceLandmarksRequest(), pose = VNDetectFaceRectanglesRequest(), bodies = VNDetectHumanRectanglesRequest()
        bodies.upperBodyOnly = true
        let h = VNImageRequestHandler(cgImage: image)
        try? h.perform([pose, bodies])
        marks.inputFaceObservations = pose.results
        try? h.perform([marks])
        let faces = (marks.results ?? []).filter { $0.confidence > 0.5 }.sorted { $0.boundingBox.height > $1.boundingBox.height }.prefix(3).map {
            Face(height: $0.boundingBox.height, yaw: abs($0.yaw?.doubleValue ?? 0), id: identify($0, image))
        }
        return (Array(faces), Double((bodies.results ?? []).filter { $0.confidence > 0.5 }.map(\.boundingBox.height).max() ?? 0))
    }
    func sight(_ image: CGImage) -> Sight {
        let (faces, body) = look(image)
        var s = Sight(body: body)
        for f in faces {
            let score = f.id.map { id in known.map { Faces.match($0, id) }.max() ?? -1 } ?? -1
            if score > s.score { s.score = score; s.mine = f.height }
            if score < Faces.KEEP { if f.yaw > 0.6 || f.id == nil { s.turned = max(s.turned, f.height) } else { s.stranger = max(s.stranger, f.height) } }
        }
        return s
    }
    /// Turns, scales and crops the face so eyes, nose and mouth sit where the model expects them, then asks the model.
    private func identify(_ o: VNFaceObservation, _ image: CGImage) -> [Float]? {
        guard let net, let l = o.landmarks, let e1 = l.leftPupil, let e2 = l.rightPupil, let nose = l.noseCrest, let lips = l.outerLips else { return nil }
        let size = CGSize(width: image.width, height: image.height)
        func pts(_ r: VNFaceLandmarkRegion2D) -> [CGPoint] { r.pointsInImage(imageSize: size) }
        guard let a = pts(e1).first, let b = pts(e2).first, let tip = pts(nose).min(by: { $0.y < $1.y }),
              let m1 = pts(lips).min(by: { $0.x < $1.x }), let m2 = pts(lips).max(by: { $0.x < $1.x }) else { return nil }
        let from = [a.x < b.x ? a : b, a.x < b.x ? b : a, tip, m1, m2]
        let to = [(38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366), (41.5493, 92.3655), (70.7299, 92.2041)].map { CGPoint(x: $0.0, y: 112 - $0.1) }
        func mean(_ p: [CGPoint]) -> CGPoint { CGPoint(x: p.map(\.x).reduce(0, +) / 5, y: p.map(\.y).reduce(0, +) / 5) }
        let mf = mean(from), mt = mean(to)
        var c = 0.0, s = 0.0, n = 0.0
        for (p, q) in zip(from, to) {
            let (x, y, u, v) = (p.x - mf.x, p.y - mf.y, q.x - mt.x, q.y - mt.y)
            c += x * u + y * v; s += x * v - y * u; n += x * x + y * y
        }
        guard n > 0 else { return nil }
        c /= n; s /= n
        let t = CGAffineTransform(a: c, b: s, c: -s, d: c, tx: mt.x - c * mf.x + s * mf.y, ty: mt.y - s * mf.x - c * mf.y)
        guard let ctx = CGContext(data: nil, width: 112, height: 112, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.interpolationQuality = .high
        ctx.concatenate(t)
        ctx.draw(image, in: CGRect(origin: .zero, size: size))
        guard let crop = ctx.makeImage(),
              let v = try? MLFeatureValue(cgImage: crop, pixelsWide: 112, pixelsHigh: 112, pixelFormatType: kCVPixelFormatType_32BGRA, options: nil),
              let input = try? MLDictionaryFeatureProvider(dictionary: ["face": v]),
              let out = try? net.prediction(from: input).featureValue(for: "id")?.multiArrayValue else { return nil }
        let id = (0..<out.count).map { out[$0].floatValue }
        let len = id.reduce(0) { $0 + $1 * $1 }.squareRoot()
        return len > 0 ? id.map { $0 / len } : nil
    }
}

/// Collects looks at one person until there are enough. Each must match an earlier one, so a second person cannot slip in.
struct Lesson {
    static let NEED = 12
    private(set) var samples: [[Float]] = [], skipped: [String: Int] = [:]
    private var odd = 0
    mutating func add(_ faces: [Faces.Face]) {
        func skip(_ why: String) { skipped[why, default: 0] += 1 }
        guard let f = faces.first else { return skip("no face") } // tallest first
        guard f.height >= 0.13 else { return skip("too far") }
        if faces.count > 1 && faces[1].height > f.height * 0.6 { return skip("two people") }
        guard let id = f.id, f.yaw < 0.7 else { return skip("turned too far") }
        if !samples.isEmpty && (samples.map { Faces.match($0, id) }.max() ?? 0) < 0.35 {
            odd += 1
            if odd >= 6 && samples.count < 4 { samples = [id]; odd = 0 } // it began with a bad look
            return skip("did not match")
        }
        odd = 0
        samples.append(id)
    }
    var done: Bool { samples.count >= Lesson.NEED }
}
