import AppKit
import AudioToolbox
import CoreAudio
import Foundation

struct CaptureError: LocalizedError {
    let errorDescription: String?

    init(_ message: String) {
        errorDescription = message
    }
}

func check(_ status: OSStatus, _ operation: String) throws {
    guard status == noErr else { throw CaptureError("\(operation) (\(status)).") }
}

struct Application: Encodable {
    let id: String
    let name: String
}

func runningApplications() -> [Application] {
    var listed = Set<String>()
    return NSWorkspace.shared.runningApplications.compactMap { app in
        guard app.activationPolicy == .regular,
              let id = app.bundleIdentifier,
              let name = app.localizedName,
              listed.insert(id).inserted else { return nil }
        return Application(id: id, name: name)
    }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
}

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
}

func audioProcesses(for appID: String) throws -> [AudioObjectID] {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var property = address(kAudioHardwarePropertyProcessObjectList)
    var size: UInt32 = 0
    try check(AudioObjectGetPropertyDataSize(system, &property, 0, nil, &size), "Не удалось получить аудиопроцессы")
    let capacity = Int(size) / MemoryLayout<AudioObjectID>.size
    if capacity == 0 { return [] }
    var processes = [AudioObjectID](repeating: kAudioObjectUnknown, count: capacity)
    let status = processes.withUnsafeMutableBufferPointer { buffer in
        AudioObjectGetPropertyData(system, &property, 0, nil, &size, buffer.baseAddress!)
    }
    try check(status, "Не удалось прочитать аудиопроцессы")

    return processes.prefix(Int(size) / MemoryLayout<AudioObjectID>.size).filter { process in
        var bundleProperty = address(kAudioProcessPropertyBundleID)
        var bundle: Unmanaged<CFString>?
        var bundleSize = UInt32(MemoryLayout.size(ofValue: bundle))
        guard AudioObjectGetPropertyData(process, &bundleProperty, 0, nil, &bundleSize, &bundle) == noErr,
              let id = bundle?.takeRetainedValue() as String? else { return false }
        return id == appID || id.hasPrefix(appID + ".")
    }
}

@available(macOS 26.0, *)
func record(appID: String, to path: String) throws {
    guard runningApplications().contains(where: { $0.id == appID }) else {
        throw CaptureError("Выбранное приложение закрыто. Запустите его и повторите.")
    }
    let description = CATapDescription(monoMixdownOfProcesses: try audioProcesses(for: appID))
    description.bundleIDs = [appID]
    description.isProcessRestoreEnabled = true
    description.name = "Prompt Party — звук приложения"
    description.isPrivate = true
    description.isExclusive = false
    description.muteBehavior = .unmuted

    var tap = AudioObjectID(kAudioObjectUnknown)
    try check(AudioHardwareCreateProcessTap(description, &tap), "Не удалось подключиться к звуку приложения")
    defer { AudioHardwareDestroyProcessTap(tap) }

    var format = AudioStreamBasicDescription()
    var formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    var formatProperty = address(kAudioTapPropertyFormat)
    try check(AudioObjectGetPropertyData(tap, &formatProperty, 0, nil, &formatSize, &format), "Не удалось определить формат аудио")
    guard format.mBytesPerFrame > 0, format.mChannelsPerFrame > 0, format.mSampleRate > 0 else {
        throw CaptureError("Приложение вернуло пустой формат аудио.")
    }

    let configuration: [String: Any] = [
        kAudioAggregateDeviceNameKey: description.name,
        kAudioAggregateDeviceUIDKey: UUID().uuidString,
        kAudioAggregateDeviceIsPrivateKey: true,
        kAudioAggregateDeviceTapAutoStartKey: true,
        kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString]],
    ]
    var device = AudioObjectID(kAudioObjectUnknown)
    try check(AudioHardwareCreateAggregateDevice(configuration as CFDictionary, &device), "Не удалось создать аудиовход")
    defer { AudioHardwareDestroyAggregateDevice(device) }

    let frameSize = format.mChannelsPerFrame * 2
    var waveFormat = AudioStreamBasicDescription(
        mSampleRate: format.mSampleRate, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: frameSize, mFramesPerPacket: 1, mBytesPerFrame: frameSize,
        mChannelsPerFrame: format.mChannelsPerFrame, mBitsPerChannel: 16, mReserved: 0
    )
    var output: ExtAudioFileRef?
    let url = URL(fileURLWithPath: path) as CFURL
    try check(ExtAudioFileCreateWithURL(url, kAudioFileWAVEType, &waveFormat, nil, 0, &output), "Не удалось открыть файл записи")
    guard let file = output else { throw CaptureError("Нет доступа к файлу записи.") }
    defer { ExtAudioFileDispose(file) }
    try check(
        ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format),
        "Не удалось подключить конвертер аудио"
    )
    try check(ExtAudioFileWriteAsync(file, 0, nil), "Не удалось подготовить запись")

    let bytesPerFrame = format.mBytesPerFrame
    var callback: AudioDeviceIOProcID?
    try check(AudioDeviceCreateIOProcIDWithBlock(&callback, device, nil) { _, input, _, _, _ in
        let frames = input.pointee.mBuffers.mDataByteSize / bytesPerFrame
        if frames > 0 { ExtAudioFileWriteAsync(file, frames, input) }
    }, "Не удалось подключить обработчик аудио")
    guard let callback else { throw CaptureError("Не удалось подключить аудиовход.") }
    defer { AudioDeviceDestroyIOProcID(device, callback) }

    try check(AudioDeviceStart(device, callback), "Не удалось начать запись. Проверьте разрешение macOS на запись системного аудио")
    defer { AudioDeviceStop(device, callback) }
    FileHandle.standardOutput.write(Data("READY\n".utf8))
    _ = readLine()
}

do {
    guard #available(macOS 26.0, *) else { throw CaptureError("Для записи приложений требуется macOS 26.") }
    let arguments = Array(CommandLine.arguments.dropFirst())
    if arguments == ["list"] {
        FileHandle.standardOutput.write(try JSONEncoder().encode(runningApplications()))
    } else if arguments.count == 3 && arguments[0] == "record" {
        try record(appID: arguments[1], to: arguments[2])
    } else {
        throw CaptureError("Неизвестная команда захвата аудио.")
    }
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(EXIT_FAILURE)
}
