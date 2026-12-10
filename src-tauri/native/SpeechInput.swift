import AVFoundation
import Speech
import Foundation
import OSLog

private let speechLog = Logger(subsystem: "app.t2e.desktop", category: "speech-input")

func speechFailureMessage(_ error: NSError) -> String {
    var current: NSError? = error
    for _ in 0..<8 {
        guard let value = current else { break }
        if value.domain == "kLSRErrorDomain" && value.code == 201 {
            return "이 Mac의 받아쓰기가 꺼져 있어요. 시스템 설정 → 키보드 → 받아쓰기를 켠 뒤 다시 시도해 주세요."
        }
        if value.domain == "kAFAssistantErrorDomain" && value.code == 1110 {
            return "음성이 들리지 않았어요. 마이크를 누르고 다시 말해 주세요."
        }
        if value.domain == "kAFAssistantErrorDomain" && [1101, 1107].contains(value.code) {
            return "Mac의 음성 인식 연결이 끊겼어요. 마이크를 눌러 새로 시작해 주세요."
        }
        current = value.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return "음성을 인식하지 못했어요. 마이크를 눌러 다시 시도해 주세요."
}

private typealias Callback = @convention(c) (UnsafePointer<CChar>) -> Void

private final class SpeechInput {
    static let shared = SpeechInput()
    var locale = "en-US"
    var id: String?
    var callback: Callback?
    var engine: AVAudioEngine?
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var recognizer: SFSpeechRecognizer?
    var transcript = ""
    var stopping = false

    func emit(_ state: String, _ message: String = "") {
        guard let id, let callback,
              let data = try? JSONSerialization.data(withJSONObject: ["id": id, "state": state, "text": transcript, "message": message]),
              let json = String(data: data, encoding: .utf8) else { return }
        json.withCString { callback($0) }
    }

    func finish(_ state: String, _ message: String = "") {
        stopAudio()
        let oldTask = task
        task = nil
        request = nil
        recognizer = nil
        emit(state, message)
        id = nil
        callback = nil
        oldTask?.cancel()
    }

    func stopAudio() {
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }
    }

    func start(_ newID: String, _ locale: String, _ callback: @escaping Callback) {
        guard id == nil else {
            let data = try! JSONSerialization.data(withJSONObject: ["id": newID, "state": "error", "message": "다른 입력창에서 음성 입력 중이에요.", "text": ""])
            String(data: data, encoding: .utf8)!.withCString { callback($0) }
            return
        }
        self.locale = locale
        id = newID; self.callback = callback; transcript = ""; stopping = false
        emit("starting")
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard self.id == newID else { return }
                guard status == .authorized else {
                    self.finish("error", "시스템 설정 → 개인정보 보호 및 보안 → 음성 인식에서 T2E를 허용해 주세요.")
                    return
                }
                AVCaptureDevice.requestAccess(for: .audio) { allowed in
                    DispatchQueue.main.async {
                        guard self.id == newID else { return }
                        guard allowed else {
                            self.finish("error", "시스템 설정 → 개인정보 보호 및 보안 → 마이크에서 T2E를 허용해 주세요.")
                            return
                        }
                        self.record(newID)
                    }
                }
            }
        }
    }

    func record(_ id: String) {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            finish("error", "On-device dictation is unavailable for this language. Enable dictation in System Settings, then try again.")
            return
        }
        self.recognizer = recognizer
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            finish("error", "사용할 마이크를 찾지 못했어요. 시스템 설정의 사운드 입력을 확인해 주세요.")
            return
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
        self.engine = engine; self.request = request
        task = recognizer.recognitionTask(with: request) { result, error in
            DispatchQueue.main.async {
                guard self.id == id else { return }
                if let result {
                    self.transcript = result.bestTranscription.formattedString
                    if result.isFinal { self.finish("done"); return }
                    self.emit(self.stopping ? "stopping" : "listening")
                }
                if let error = error as NSError? {
                    speechLog.error("Recognition failed: domain=\(error.domain, privacy: .public) code=\(error.code) stopping=\(self.stopping)")
                    if self.stopping && !self.transcript.isEmpty { self.finish("done") }
                    else { self.finish("error", speechFailureMessage(error)) }
                }
            }
        }
        do {
            engine.prepare()
            try engine.start()
            emit("listening")
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
                if self.id == id { self.stop(id, false) }
            }
        } catch {
            let error = error as NSError
            speechLog.error("Audio engine start failed: domain=\(error.domain, privacy: .public) code=\(error.code)")
            finish("error", "마이크를 시작하지 못했어요. 다른 앱의 마이크 사용과 사운드 입력을 확인해 주세요.")
        }
    }

    func stop(_ id: String, _ cancel: Bool) {
        guard self.id == id else { return }
        if cancel || request == nil { finish("cancelled"); return }
        if stopping { return }
        stopping = true
        stopAudio()
        request?.endAudio()
        emit("stopping")
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            if self.id == id { self.finish("done") }
        }
    }
}

@_cdecl("t2e_speech_start")
public func speechStart(_ id: UnsafePointer<CChar>, _ language: UnsafePointer<CChar>, _ callback: @escaping @convention(c) (UnsafePointer<CChar>) -> Void) {
    let value = String(cString: id)
    let locale = String(cString: language)
    DispatchQueue.main.async { SpeechInput.shared.start(value, locale, callback) }
}

@_cdecl("t2e_speech_stop")
public func speechStop(_ id: UnsafePointer<CChar>, _ cancel: Bool) {
    let value = String(cString: id)
    DispatchQueue.main.async { SpeechInput.shared.stop(value, cancel) }
}
