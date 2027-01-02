import AVFoundation
import Speech
import Foundation
import OSLog

private let speechLog = Logger(subsystem: "app.t2e.desktop", category: "speech-input")
private let listeningLimit: TimeInterval = 5 * 60

private func speechText(_ locale: String, _ en: String, _ ko: String) -> String {
    locale == "ko-KR" ? ko : en
}

private func missingMicrophone(_ locale: String) -> String {
    speechText(locale, "No microphone was found. Check the sound input in System Settings.", "사용할 마이크를 찾지 못했어요. 시스템 설정의 사운드 입력을 확인해 주세요.")
}

func speechFailureMessage(_ error: NSError, _ locale: String) -> String {
    var current: NSError? = error
    for _ in 0..<8 {
        guard let value = current else { break }
        if value.domain == "kLSRErrorDomain" && value.code == 201 {
            return speechText(locale, "Dictation is off on this Mac. Turn on Dictation under Keyboard in System Settings and try again.", "이 Mac의 받아쓰기가 꺼져 있어요. 시스템 설정 → 키보드 → 받아쓰기를 켠 뒤 다시 시도해 주세요.")
        }
        if value.domain == "kAFAssistantErrorDomain" && value.code == 1110 {
            return speechText(locale, "No voice was heard. Press the microphone and speak again.", "음성이 들리지 않았어요. 마이크를 누르고 다시 말해 주세요.")
        }
        if value.domain == "kAFAssistantErrorDomain" && [1101, 1107].contains(value.code) {
            return speechText(locale, "Your Mac lost its connection to speech recognition. Press the microphone to start again.", "Mac의 음성 인식 연결이 끊겼어요. 마이크를 눌러 새로 시작해 주세요.")
        }
        current = value.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return speechText(locale, "Speech recognition failed. Press the microphone to try again.", "음성을 인식하지 못했어요. 마이크를 눌러 다시 시도해 주세요.")
}

#if compiler(>=6.2) && !T2E_OLDER_SPEECH_ONLY
@available(macOS 26.0, *)
final class AnalyzerDictation: @unchecked Sendable {
    private let transcriber: SpeechTranscriber
    private let analyzer: SpeechAnalyzer
    private let format: AVAudioFormat
    private let inputs: AsyncStream<AnalyzerInput>
    private let feed: AsyncStream<AnalyzerInput>.Continuation
    private var converter: AVAudioConverter?

    private init(_ transcriber: SpeechTranscriber, _ format: AVAudioFormat) {
        self.transcriber = transcriber
        self.format = format
        analyzer = SpeechAnalyzer(modules: [transcriber])
        (inputs, feed) = AsyncStream<AnalyzerInput>.makeStream()
    }

    static func prepare(_ identifier: String) async -> AnalyzerDictation? {
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) else { return nil }
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
        if await AssetInventory.status(forModules: [transcriber]) != .installed {
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                    Task.detached(priority: .utility) {
                        do { try await request.downloadAndInstall() }
                        catch { speechLog.error("Speech model install failed: \((error as NSError).domain, privacy: .public) \((error as NSError).code)") }
                    }
                    return nil
                }
            } catch {
                speechLog.error("Speech model is unavailable: \((error as NSError).domain, privacy: .public) \((error as NSError).code)")
                return nil
            }
            guard await AssetInventory.status(forModules: [transcriber]) == .installed else { return nil }
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return nil }
        return AnalyzerDictation(transcriber, format)
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        if converter == nil {
            converter = AVAudioConverter(from: buffer.format, to: format)
            converter?.primeMethod = .none
        }
        guard let converter else { return }
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 64
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
        var fed = false
        var failure: NSError?
        let status = converter.convert(to: converted, error: &failure) { _, state in
            if fed { state.pointee = .noDataNow; return nil }
            fed = true
            state.pointee = .haveData
            return buffer
        }
        if status != .error && converted.frameLength > 0 { feed.yield(AnalyzerInput(buffer: converted)) }
    }

    func run(_ update: @escaping (String) -> Void) async throws -> String {
        try await analyzer.start(inputSequence: inputs)
        var settled = ""
        for try await result in transcriber.results {
            let text = String(result.text.characters)
            if result.isFinal { settled += text; update(settled) }
            else { update(settled + text) }
        }
        return settled
    }

    func end() {
        feed.finish()
        Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
    }

    func cancel() {
        feed.finish()
        Task { await analyzer.cancelAndFinishNow() }
    }
}
#endif

private typealias Callback = @convention(c) (UnsafePointer<CChar>) -> Void

private final class SpeechInput: @unchecked Sendable {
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
    var endInput: (() -> Void)?
    var cancelInput: (() -> Void)?

    func emit(_ state: String, _ message: String = "") {
        guard let id, let callback,
              let data = try? JSONSerialization.data(withJSONObject: ["id": id, "state": state, "text": transcript, "message": message]),
              let json = String(data: data, encoding: .utf8) else { return }
        json.withCString { callback($0) }
    }

    func finish(_ state: String, _ message: String = "") {
        stopAudio()
        let oldTask = task
        let oldInput = cancelInput
        task = nil
        request = nil
        recognizer = nil
        endInput = nil
        cancelInput = nil
        emit(state, message)
        id = nil
        callback = nil
        oldTask?.cancel()
        oldInput?()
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
            let data = try! JSONSerialization.data(withJSONObject: ["id": newID, "state": "error", "message": speechText(locale, "Dictation is active in another input field.", "다른 입력창에서 음성 입력 중이에요."), "text": ""])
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
                    self.finish("error", speechText(locale, "Allow T2E under Speech Recognition in System Settings → Privacy & Security.", "시스템 설정 → 개인정보 보호 및 보안 → 음성 인식에서 T2E를 허용해 주세요."))
                    return
                }
                AVCaptureDevice.requestAccess(for: .audio) { allowed in
                    DispatchQueue.main.async {
                        guard self.id == newID else { return }
                        guard allowed else {
                            self.finish("error", speechText(locale, "Allow T2E under Microphone in System Settings → Privacy & Security.", "시스템 설정 → 개인정보 보호 및 보안 → 마이크에서 T2E를 허용해 주세요."))
                            return
                        }
                        self.record(newID)
                    }
                }
            }
        }
    }

    func record(_ id: String) {
        #if compiler(>=6.2) && !T2E_OLDER_SPEECH_ONLY
        guard #available(macOS 26.0, *) else { recordWithRecognizer(id); return }
        let locale = self.locale
        Task { @MainActor in
            let dictation = await AnalyzerDictation.prepare(locale)
            guard self.id == id, !self.stopping else { return }
            if let dictation { self.recordWithAnalyzer(id, dictation) } else { self.recordWithRecognizer(id) }
        }
        #else
        recordWithRecognizer(id)
        #endif
    }

    func listen(_ id: String, _ engine: AVAudioEngine) -> Bool {
        do {
            engine.prepare()
            try engine.start()
            emit("listening")
            DispatchQueue.main.asyncAfter(deadline: .now() + listeningLimit) {
                if self.id == id { self.stop(id, false) }
            }
            return true
        } catch {
            let error = error as NSError
            speechLog.error("Audio engine start failed: domain=\(error.domain, privacy: .public) code=\(error.code)")
            finish("error", speechText(locale, "The microphone could not start. Check other apps using the microphone and the sound input settings.", "마이크를 시작하지 못했어요. 다른 앱의 마이크 사용과 사운드 입력을 확인해 주세요."))
            return false
        }
    }

    #if compiler(>=6.2) && !T2E_OLDER_SPEECH_ONLY
    @available(macOS 26.0, *)
    func recordWithAnalyzer(_ id: String, _ dictation: AnalyzerDictation) {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            finish("error", missingMicrophone(locale))
            return
        }
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in dictation.append(buffer) }
        self.engine = engine
        endInput = { dictation.end() }
        cancelInput = { dictation.cancel() }
        Task { @MainActor in
            do {
                let text = try await dictation.run { text in
                    DispatchQueue.main.async {
                        guard self.id == id else { return }
                        self.transcript = text
                        self.emit(self.stopping ? "stopping" : "listening")
                    }
                }
                DispatchQueue.main.async {
                    guard self.id == id else { return }
                    if !text.isEmpty { self.transcript = text }
                    self.finish("done")
                }
            } catch {
                let error = error as NSError
                speechLog.error("Transcription failed: domain=\(error.domain, privacy: .public) code=\(error.code) stopping=\(self.stopping)")
                DispatchQueue.main.async {
                    guard self.id == id else { return }
                    if self.stopping && !self.transcript.isEmpty { self.finish("done"); return }
                    guard !self.stopping, self.transcript.isEmpty else {
                        self.finish("error", speechFailureMessage(error, self.locale))
                        return
                    }
                    self.stopAudio()
                    self.endInput = nil
                    self.cancelInput = nil
                    dictation.cancel()
                    self.recordWithRecognizer(id)
                }
            }
        }
        _ = listen(id, engine)
    }
    #endif

    func recordWithRecognizer(_ id: String) {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            finish("error", speechText(locale, "On-device dictation is unavailable for this language. Enable dictation in System Settings, then try again.", "이 언어에서는 기기 내 받아쓰기를 사용할 수 없어요. 시스템 설정에서 받아쓰기를 켠 뒤 다시 시도해 주세요."))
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
            finish("error", missingMicrophone(locale))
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
                    else { self.finish("error", speechFailureMessage(error, self.locale)) }
                }
            }
        }
        _ = listen(id, engine)
    }

    func stop(_ id: String, _ cancel: Bool) {
        guard self.id == id else { return }
        if cancel || (request == nil && endInput == nil) { finish("cancelled"); return }
        if stopping { return }
        stopping = true
        stopAudio()
        request?.endAudio()
        endInput?()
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
